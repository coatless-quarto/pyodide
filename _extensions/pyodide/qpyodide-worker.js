// quarto-pyodide worker.
//
// The page inlines this file and starts it as a module Web Worker from a blob
// URL, so Python loads and runs off the main thread and the page stays
// responsive. It speaks a small message protocol with qpyodide-engine.js:
//
//   page -> worker  {type: "init", indexURL, homeDir, packages, runtimeSource, interruptBuffer}
//                   {type: "run", runId, code, label, warning, figWidth, figHeight, dpi, pixelRatio}
//   worker -> page  {type: "status", message}
//                   {type: "ready", pyodideVersion, pythonVersion, failedPackages}
//                   {type: "fatal", message}
//                   {type: "stream", runId, name, text}
//                   {type: "display", runId, data, metadata}
//                   {type: "packages", runId, names}
//                   {type: "done", runId, error}
//
// The file is also evaluated as a classic script by the unit tests, so it
// uses no import or export statements.

/**
 * Collects stdout and stderr text and posts it in batches, so a loop that
 * prints thousands of lines sends a handful of messages instead of thousands.
 */
class StreamBuffer {
  constructor(post, now = () => performance.now(), maxDelayMs = 50, maxChars = 65536) {
    this.post = post
    this.now = now
    this.maxDelayMs = maxDelayMs
    this.maxChars = maxChars
    this.runId = null
    this.name = null
    this.text = ''
    this.since = 0
    this.timer = null
  }

  write(name, text) {
    if (!text) return
    if (this.text && name !== this.name) this.flush()
    if (!this.text) {
      this.name = name
      this.since = this.now()
      // Code that awaits gives the worker's event loop a turn; flush then so
      // output appears while the cell is still running.
      if (typeof setTimeout === 'function') {
        this.timer = setTimeout(() => this.flush(), this.maxDelayMs)
      }
    }
    this.text += text
    if (this.text.length >= this.maxChars || this.now() - this.since >= this.maxDelayMs) {
      this.flush()
    }
  }

  flush() {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.text) return
    const message = { type: 'stream', runId: this.runId, name: this.name, text: this.text }
    this.text = ''
    this.name = null
    this.post(message)
  }
}

/**
 * Keyword arguments for the runtime's run(). Unset options become undefined:
 * Pyodide converts undefined to None but null to `jsnull`, which Python code
 * comparing against None does not expect.
 */
function runKwargs({ label, warning, figWidth, figHeight, dpi, pixelRatio }) {
  const value = (option) => (option === null ? undefined : option)
  return {
    label,
    warning,
    fig_width: value(figWidth),
    fig_height: value(figHeight),
    dpi: value(dpi),
    pixel_ratio: value(pixelRatio),
  }
}

self.qpyodideWorker = { StreamBuffer, runKwargs }

const post = (message) => postMessage(message)
const buffer = new StreamBuffer(post)

let pyodide = null
let runtime = null
let ready = null
let queue = Promise.resolve()

const errorMessage = (error) => (error && error.message) || String(error)

function streamWriter(name) {
  const decoder = new TextDecoder()
  return {
    write(bytes) {
      buffer.write(name, decoder.decode(bytes, { stream: true }))
      return bytes.length
    },
  }
}

async function installPackages(packages) {
  const micropip = pyodide.pyimport('micropip')
  try {
    await micropip.install(pyodide.toPy(packages))
    return []
  } catch {
    // One bad name fails the whole batch. Install the rest one at a time so
    // the reader gets everything that can be installed.
    const failed = []
    for (const name of packages) {
      try {
        await micropip.install(name)
      } catch {
        failed.push(name)
      }
    }
    return failed
  } finally {
    micropip.destroy()
  }
}

async function init({ indexURL, homeDir, packages = [], runtimeSource, interruptBuffer }) {
  try {
    const { loadPyodide } = await import(indexURL + 'pyodide.mjs')
    pyodide = await loadPyodide({ indexURL, env: { HOME: homeDir } })
    pyodide.setStdout(streamWriter('stdout'))
    pyodide.setStderr(streamWriter('stderr'))
    pyodide.setStdin({ error: true })
    if (interruptBuffer) {
      pyodide.setInterruptBuffer(new Int32Array(interruptBuffer))
    }

    post({ type: 'status', message: 'Starting Python…' })
    await pyodide.loadPackage(['micropip', 'pyodide-http'], { messageCallback: () => {} })

    pyodide.FS.mkdirTree('/tmp/qpyodide')
    pyodide.FS.writeFile('/tmp/qpyodide/_qpyodide.py', runtimeSource)
    pyodide.runPython("import sys\nif '/tmp/qpyodide' not in sys.path: sys.path.insert(0, '/tmp/qpyodide')")
    runtime = pyodide.pyimport('_qpyodide')

    const emit = (json) => {
      buffer.flush()
      post({ ...JSON.parse(json), runId: buffer.runId })
    }
    runtime.setup(emit, homeDir)

    let failedPackages = []
    if (packages.length > 0) {
      post({ type: 'status', message: `Installing packages: ${packages.join(', ')}` })
      failedPackages = await installPackages(packages)
    }

    post({
      type: 'ready',
      pyodideVersion: pyodide.version,
      pythonVersion: pyodide.runPython('import sys\nsys.version.split()[0]'),
      failedPackages,
    })
  } catch (error) {
    post({ type: 'fatal', message: errorMessage(error) })
    throw error
  }
}

async function run(message) {
  const { runId, code } = message
  buffer.runId = runId
  let error = null
  try {
    let announced = false
    await pyodide.loadPackagesFromImports(code, {
      messageCallback: (message) => {
        const match = /^Loading (.+)$/.exec(message)
        if (match && !announced) {
          announced = true
          post({ type: 'packages', runId, names: match[1].split(', ') })
        }
      },
      errorCallback: (message) => buffer.write('stderr', message + '\n'),
    })
    const result = await runtime.run.callKwargs(code, runKwargs(message))
    if (typeof result === 'string') error = JSON.parse(result)
  } catch (caught) {
    error = { name: 'Error', message: errorMessage(caught), traceback: '', interrupted: false }
  }
  buffer.flush()
  post({ type: 'done', runId, error })
}

// Registered before anything is awaited: a module worker drops messages that
// arrive while its top level is still waiting.
self.onmessage = (event) => {
  const message = event.data
  if (message.type === 'init') {
    ready = init(message)
  } else if (message.type === 'run') {
    // Runs wait for startup and then go one at a time, in the order sent.
    const startup = ready ?? Promise.reject(new Error('Python has not been started.'))
    queue = queue
      .then(() => startup)
      .then(
        () => run(message),
        (error) => post({
          type: 'done',
          runId: message.runId,
          error: { name: 'Error', message: errorMessage(error), traceback: '', interrupted: false },
        }),
      )
  }
}
