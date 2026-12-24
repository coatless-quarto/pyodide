// quarto-pyodide worker.
//
// The page inlines this file and starts it as a module Web Worker from a blob
// URL, so Python loads and runs off the main thread and the page stays
// responsive. It speaks a small message protocol with qpyodide-engine.js:
//
//   page -> worker  {type: "init", indexURL, homeDir, packages, runtimeSource, helpSource, exercisesSource, interruptBuffer, mayStartAgain}
//                   {type: "run", runId, code, label, warning, figWidth, figHeight, dpi, pixelRatio, input, envir, exercise, solution, checks, mistakes}
//                   {type: "cancel", runId}
//                   {type: "input", runId, text}
//                   {type: "variables"}
//                   {type: "table", view, envir, name, start}
//   worker -> page  {type: "status", message}
//                   {type: "ready", pyodideVersion, pythonVersion, failedPackages}
//                   {type: "fatal", message}
//                   {type: "stuck"}
//                   {type: "slow", runId}
//                   {type: "stream", runId, name, text}
//                   {type: "display", runId, data, metadata}
//                   {type: "packages", runId, names, wanted}
//                   {type: "loaded", runId}
//                   {type: "input", runId, prompt}
//                   {type: "verdict", runId, correct, message, detail}
//                   {type: "done", runId, error}
//                   {type: "variables", variables}
//                   {type: "table", view, envir, name, table}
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
    this.lastPost = -Infinity
    this.timer = null
  }

  write(name, text) {
    if (!text) return
    if (this.text && name !== this.name) this.flush()
    if (!this.text) {
      this.name = name
      // Code that awaits gives the worker's event loop a turn; flush then so
      // output appears while the cell is still running.
      if (typeof setTimeout === 'function') {
        this.timer = setTimeout(() => this.flush(), this.maxDelayMs)
      }
    }
    this.text += text
    // Synchronous code never gives the timer a turn, so a write decides for
    // itself: post at once unless something was posted in the last 50 ms.
    // A print followed by a long computation then shows before it.
    if (this.text.length >= this.maxChars || this.now() - this.lastPost >= this.maxDelayMs) {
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
    this.lastPost = this.now()
    this.post(message)
  }
}

/**
 * Keyword arguments for the runtime's run(). Unset options become undefined:
 * Pyodide converts undefined to None but null to `jsnull`, which Python code
 * comparing against None does not expect.
 */
function runKwargs({ label, warning, figWidth, figHeight, dpi, pixelRatio, input, envir, exercise, solution, checks, mistakes, setup, inherit, part }) {
  const value = (option) => (option === null ? undefined : option)
  return {
    label,
    warning,
    fig_width: value(figWidth),
    fig_height: value(figHeight),
    dpi: value(dpi),
    pixel_ratio: value(pixelRatio),
    allow_input: input === true,
    envir: value(envir),
    exercise: exercise === true,
    solution: value(solution),
    checks: value(checks),
    mistakes: value(mistakes),
    setup: value(setup),
    inherit: inherit !== false,
    part: part === true,
  }
}

const errorMessage = (error) => (error && error.message) || String(error)

/**
 * The packages among `names` that `code` imports itself. The rest are what
 * those depend on. Empty if Pyodide can't say.
 */
function wantedPackages(pyodide, code, names) {
  try {
    const packages = pyodide.lockfile?.packages ?? pyodide._api.lockfile_packages
    const found = pyodide.pyodide_py.code.find_imports(code)
    const imported = new Set(found.toJs().map((module) => module.split('.')[0]))
    found.destroy()
    return Object.values(packages)
      .filter(({ name, imports }) => names.includes(name) && imports.some((module) => imported.has(module.split('.')[0])))
      .map(({ name }) => name)
      .sort()
  } catch {
    return []
  }
}

// How long a download may take before the file is requested again, how long that
// second request may take, and how long if the first one failed altogether.
const PATIENCE_MS = 10000
const RETRY_MS = 4000
const LAST_CHANCE_MS = 60000

// jsDelivr sends files through several networks and picks one for each reader. The
// second address is always the same one of them.
const JSDELIVR = ['https://cdn.jsdelivr.net/', 'https://fastly.jsdelivr.net/']

/** The address of the same file on another server, or null if there is none. */
function elsewhere(url) {
  const at = JSDELIVR.findIndex((server) => String(url).startsWith(server))
  return at === -1 ? null : JSDELIVR[1 - at] + String(url).slice(JSDELIVR[at].length)
}

/**
 * Gets past connections that are very slow for no reason the reader can do
 * anything about: a new one is often many times faster, or another server. The file
 * is requested again while the first request goes on. If the reader's own connection is slow
 * the second is no faster, so it soon ends, to leave the bandwidth to the first.
 * Each round takes twice as long as the one before.
 */
function createRescuer({ fetch, onSlow = () => {} }) {
  /** The response once all of it is there: a download can also stop halfway. */
  async function complete(response) {
    const { status, statusText, headers } = response
    return new Response(await response.arrayBuffer(), { status, statusText, headers })
  }

  /** What `work` gives before the time is over. It has to end the requests it gets the signal for. */
  async function within(ms, work) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), ms)
    try {
      return await work(controller.signal)
    } finally {
      clearTimeout(timer)
      // Nobody reads the answer to a request without CORS. If it is still open when
      // the worker ends, the browser drops the file from the cache.
      controller.abort()
    }
  }

  /** The file if all of it arrives, or null. */
  async function copy(url, options, signal) {
    try {
      const response = await fetch(url, { ...options, signal })
      return response.ok ? await complete(response) : null
    } catch {
      return null
    }
  }

  /**
   * The file over another connection, or null. Browsers don't use the same
   * connection for requests with and without credentials. The page may not read
   * the answer to this one, but Chrome and Edge keep it in the cache for the
   * next request. In others it doesn't help, and the first download goes on.
   */
  async function freshCopy(url, options, signal) {
    try {
      await fetch(url, { mode: 'no-cors', credentials: 'include', cache: 'reload', signal })
    } catch {
      return null
    }
    return copy(url, options, signal)
  }

  /**
   * What `download` gives, or what `rescue` gives if that is sooner. `rescue`
   * gets the time it may take, and gives undefined if that was not enough. After
   * an error, `recover` does the same.
   */
  function either(download, rescue, stuck = () => true, recover = rescue) {
    return new Promise((resolve, reject) => {
      let round = 1
      let timer = null
      let over = false
      const finish = (settle, value) => {
        over = true
        clearTimeout(timer)
        settle(value)
      }
      const retry = async () => {
        if (stuck()) {
          onSlow()
          const rescued = await rescue(round * RETRY_MS)
          if (over) return
          if (rescued !== undefined) {
            finish(resolve, rescued)
            return
          }
          round *= 2
        }
        timer = setTimeout(retry, round * PATIENCE_MS)
      }
      timer = setTimeout(retry, round * PATIENCE_MS)
      download.then(
        (value) => finish(resolve, value),
        async (error) => {
          clearTimeout(timer)
          try {
            const rescued = await recover(LAST_CHANCE_MS, error)
            if (rescued === undefined) finish(reject, error)
            else finish(resolve, rescued)
          } catch (reason) {
            finish(reject, reason)
          }
        },
      )
    })
  }

  return {
    /**
     * fetch() that looks after the files under `base`. The rest are requests by the
     * reader's code. Once another server has been faster, files come from there.
     */
    fetchFrom(base) {
      let moved = false
      return (input, options) => {
        if (!String(input).startsWith(base)) return fetch(input, options)
        const url = moved ? elsewhere(input) : input
        const other = elsewhere(url)
        const before = moved
        return either(fetch(url, options).then(complete), async (ms) => {
          const file = other && (await within(ms, (signal) => copy(other, options, signal)))
          if (file) moved = !before
          return file ?? (await within(ms, (signal) => freshCopy(url, options, signal))) ?? undefined
        })
      }
    },

    /**
     * What `download` gives, or null once there are copies of the `files` it
     * still waits for. Starting again then finds them in the browser's cache. If
     * they are from another server, `moved` is called first.
     */
    load(download, files, arrived, moved = () => {}) {
      // The browser lists these as arrived, whether or not they did.
      const copied = new Map()
      const missing = () => files().filter((url) => !(copied.get(url) ?? arrived(url)))
      const replace = async (ms) => {
        const others = missing().map(elsewhere)
        if (others.every((url) => url) && (await within(ms, (signal) => Promise.all(others.map((url) => copy(url, {}, signal))))).every((file) => file)) {
          moved()
          return null
        }
        await within(ms, (signal) => Promise.all(missing().map(async (url) => copied.set(url, (await freshCopy(url, {}, signal)) !== null))))
        return missing().length === 0 ? null : undefined
      }
      return either(download, replace, () => missing().length > 0, async (ms, cause) => {
        // The browser also lists a file that broke off, or an error page in its
        // place. Whole files come from the cache now, and the others again.
        const listed = files().filter((url) => !missing().includes(url))
        await within(ms, (signal) => Promise.all(listed.map(async (url) => copied.set(url, (await copy(url, {}, signal)) !== null))))
        if (missing().length === 0 || (await replace(ms)) === null) return null
        const lost = new URL(missing()[0])
        throw new Error(`Couldn't download ${lost.pathname.split('/').pop()} from ${lost.host}.`, { cause })
      })
    },
  }
}

/**
 * What `start` gives. If Pyodide can't read its WebAssembly file, it only logs
 * that and never finishes. Here, that is an error like any other.
 */
async function noticeBrokenWasm(start, wasm = WebAssembly) {
  const { instantiateStreaming } = wasm
  try {
    return await new Promise((resolve, reject) => {
      wasm.instantiateStreaming = async (...given) => {
        try {
          return await instantiateStreaming(...given)
        } catch (error) {
          reject(error)
          throw error
        }
      }
      start().then(resolve, reject)
    })
  } finally {
    wasm.instantiateStreaming = instantiateStreaming
  }
}

/** The files that Pyodide loads to start. Releases before 314 have a script with another name. */
function coreFiles(indexURL, version) {
  const script = version.startsWith('0.') ? 'pyodide.asm.js' : 'pyodide.asm.mjs'
  return ['pyodide.mjs', script, 'pyodide.asm.wasm', 'pyodide-lock.json', 'python_stdlib.zip'].map((file) => new URL(indexURL + file).href)
}

// The number Pyodide's interrupt flag has to hold for a KeyboardInterrupt.
const SIGINT = 2

/**
 * The page's interrupt flag, for Pyodide. Pyodide reads it and then sets it to
 * 0, which loses a Stop that comes in between. Here, reading does both at once.
 */
const interruptFlag = (view) => ({
  get 0() {
    return Atomics.exchange(view, 0, 0)
  },
  set 0(value) {},
})

const INTERRUPTED = { name: 'KeyboardInterrupt', message: 'Execution interrupted.', traceback: '', interrupted: true }

/**
 * Runs cells, one at a time. On a cross-origin isolated page Stop sets the
 * interrupt flag, which stops Python code. Pyodide's package loader must not
 * see it: interrupted, it carries on and leaves a package half installed. Stop
 * also sends `cancel`, and during that phase the run then reports itself
 * interrupted at once and its code never runs. Python that is paused, in
 * input(), time.sleep() or await, does not see the flag either; `cancel` ends
 * the wait.
 */
function createRunner({ pyodide, runtime, post, buffer, clearInterrupt = () => {}, uninterrupted = (work) => work() }) {
  let current = null

  return {
    async run(message) {
      const { runId, code, solution, checks, mistakes, setup } = message
      const state = { runId, loading: true, running: false, cancelled: false, answer: null }
      current = state
      // Post anything a cancelled run left behind under its own id, which the
      // page ignores, rather than as this run's output.
      buffer.flush()
      buffer.runId = runId
      let error = null
      try {
        let announced = false
        // Apart, as a mistake in one would hide what the other imports.
        const prepares = (setup ?? []).map(([, source]) => source)
        for (const source of [...prepares, code, solution, ...(mistakes ?? []), checks].filter(Boolean)) {
          await uninterrupted(() => pyodide.loadPackagesFromImports(source, {
            messageCallback: (text) => {
              const match = /^Loading (.+)$/.exec(text)
              if (match && !announced) {
                announced = true
                const names = match[1].split(', ')
                post({ type: 'packages', runId, names, wanted: wantedPackages(pyodide, source, names) })
              }
            },
            errorCallback: (text) => buffer.write('stderr', text + '\n'),
          }))
        }
        state.loading = false
        if (state.cancelled) return
        if (announced) post({ type: 'loaded', runId })
        state.running = true
        const result = await runtime.run.callKwargs(code, runKwargs(message))
        if (typeof result === 'string') error = JSON.parse(result)
      } catch (caught) {
        if (state.cancelled) return
        // Stop can also land just before or after the reader's code.
        error = caught?.type === 'KeyboardInterrupt'
          ? INTERRUPTED
          : { name: 'Error', message: errorMessage(caught), traceback: '', interrupted: false }
      }
      state.running = false
      buffer.flush()
      post({ type: 'done', runId, error })
    },

    cancel(runId) {
      const state = current
      if (!state || state.runId !== runId || state.cancelled) return
      if (state.answer) {
        // The missing answer raises KeyboardInterrupt. The flag would raise a
        // second one while the first is being handled.
        clearInterrupt()
        state.answer(undefined)
        state.answer = null
        return
      }
      if (state.running) {
        // This message only gets here while Python is paused. If the flag were
        // still set, it would go off in the event loop's code.
        clearInterrupt()
        runtime.interrupt()
        return
      }
      if (!state.loading) return
      clearInterrupt()
      state.cancelled = true
      buffer.flush()
      post({ type: 'done', runId, error: INTERRUPTED })
    },

    /** Tell the page if the run is waiting for packages for longer than usual. */
    slow() {
      if (!current?.loading || current.cancelled) return false
      post({ type: 'slow', runId: current.runId })
      return true
    },

    /** Ask the page for a line of input: a promise of the text, or undefined after Stop. */
    ask(prompt) {
      const state = current
      buffer.flush()
      return new Promise((resolve) => {
        state.answer = resolve
        post({ type: 'input', runId: state.runId, prompt })
      })
    },

    answer(runId, text) {
      const state = current
      if (!state || state.runId !== runId || !state.answer) return
      state.answer(text)
      state.answer = null
    },
  }
}

/**
 * Load what cells may need right away: `micropip` to install packages, and what lets
 * `requests` and `urllib` read from the web. A copy of Pyodide that somebody hosts may
 * lack the latter.
 */
async function loadHelpers(pyodide) {
  const quiet = { messageCallback: () => {} }
  try {
    await pyodide.loadPackage(['micropip', 'pyodide-http'], quiet)
  } catch (error) {
    if (!String(error).includes("'pyodide-http'")) throw error
    await pyodide.loadPackage(['micropip'], quiet)
  }
}

self.qpyodideWorker = { StreamBuffer, interruptFlag, runKwargs, wantedPackages, createRescuer, noticeBrokenWasm, coreFiles, loadHelpers, createRunner }

const post = (message) => postMessage(message)
const buffer = new StreamBuffer(post)

let pyodide = null
let runtime = null
let runner = null
let ready = null
let started = false
let queue = Promise.resolve()
let interruptView = null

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

/**
 * Download and start Pyodide. Null means that a new worker would be faster, and the
 * page has been told from which address.
 */
async function loadCore({ indexURL, homeDir, mayStartAgain }) {
  const rescuer = createRescuer({
    fetch: self.fetch.bind(self),
    onSlow: () => {
      if (runner?.slow() || started) return
      const doing = pyodide ? 'installing packages' : 'loading Python'
      post({ type: 'status', message: `Still ${doing}. The connection seems slow.` })
    },
  })
  let release = ''
  const start = async () => {
    const { loadPyodide, version } = await import(indexURL + 'pyodide.mjs')
    release = version
    return noticeBrokenWasm(() => loadPyodide({ indexURL, env: { HOME: homeDir } }))
  }
  const files = () => coreFiles(indexURL, release)
  const arrived = (url) => performance.getEntriesByName(url).length > 0
  let from = indexURL
  const core = await (mayStartAgain ? rescuer.load(start(), files, arrived, () => { from = elsewhere(indexURL) }) : start())
  if (!core) post({ type: 'stuck', indexURL: from })
  // Only packages from here on. Browsers can't start a script again, and they
  // keep the compiled WebAssembly only if Pyodide downloads it by itself.
  self.fetch = rescuer.fetchFrom(indexURL)
  return core
}

async function init(message) {
  const { indexURL, homeDir, packages = [], runtimeSource, helpSource, exercisesSource, interruptBuffer } = message
  try {
    pyodide = await loadCore(message)
    if (!pyodide) return
    pyodide.setStdout(streamWriter('stdout'))
    pyodide.setStderr(streamWriter('stderr'))
    pyodide.setStdin({ error: true })
    if (interruptBuffer) {
      interruptView = new Int32Array(interruptBuffer)
      pyodide.setInterruptBuffer(interruptFlag(interruptView))
    }

    post({ type: 'status', message: 'Loading Python…' })
    await loadHelpers(pyodide)

    pyodide.FS.mkdirTree('/tmp/qpyodide')
    pyodide.FS.writeFile('/tmp/qpyodide/_qpyodide.py', runtimeSource)
    if (helpSource) pyodide.FS.writeFile('/tmp/qpyodide/_qpyodide_help.py', helpSource)
    if (exercisesSource) pyodide.FS.writeFile('/tmp/qpyodide/_qpyodide_exercises.py', exercisesSource)
    pyodide.runPython("import sys\nif '/tmp/qpyodide' not in sys.path: sys.path.insert(0, '/tmp/qpyodide')")
    runtime = pyodide.pyimport('_qpyodide')

    const emit = (json) => {
      buffer.flush()
      post({ ...JSON.parse(json), runId: buffer.runId })
    }
    const setInterrupt = (value) => {
      if (interruptView) Atomics.store(interruptView, 0, value)
    }
    const clearInterrupt = () => setInterrupt(0)
    runtime.setup(emit, homeDir, (prompt) => runner.ask(prompt), { set: () => setInterrupt(SIGINT), clear: clearInterrupt })
    runner = createRunner({ pyodide, runtime, post, buffer, clearInterrupt, uninterrupted })

    let failedPackages = []
    if (packages.length > 0) {
      post({ type: 'status', message: `Installing ${packages.join(', ')}` })
      failedPackages = await installPackages(packages)
    }

    started = true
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

/** Do `work` without Python seeing the interrupt flag. */
async function uninterrupted(work) {
  if (!interruptView) return work()
  pyodide.setInterruptBuffer(undefined)
  try {
    return await work()
  } finally {
    pyodide.setInterruptBuffer(interruptFlag(interruptView))
  }
}

/** List the variables. A Stop meant for the next run must not end this instead. */
function listVariables() {
  return uninterrupted(() => post({ type: 'variables', variables: JSON.parse(runtime.variables()) }))
}

/** Read some rows of a table. */
function readTable({ view, envir, name, start }) {
  return uninterrupted(() => post({ type: 'table', view, envir, name, table: JSON.parse(runtime.table(name, envir ?? '', start)) }))
}

// Registered before anything is awaited: a module worker drops messages that
// arrive while its top level is still waiting.
self.onmessage = (event) => {
  const message = event.data
  if (message.type === 'init') {
    ready = init(message)
  } else if (message.type === 'cancel') {
    // Handled at once, not queued: the run it names may be awaiting packages.
    runner?.cancel(message.runId)
  } else if (message.type === 'input') {
    // Also at once: the run is paused until this arrives.
    runner?.answer(message.runId, message.text)
  } else if (message.type === 'variables') {
    // Between runs: code that is still running may be changing them.
    queue = queue.then(listVariables).catch(() => {})
  } else if (message.type === 'table') {
    queue = queue.then(() => readTable(message)).catch(() => {})
  } else if (message.type === 'run') {
    // Runs wait for startup and then go one at a time, in the order sent.
    const startup = ready ?? Promise.reject(new Error('Python has not been started.'))
    queue = queue
      .then(() => startup)
      .then(
        () => runner.run(message),
        (error) => post({
          type: 'done',
          runId: message.runId,
          error: { name: 'Error', message: errorMessage(error), traceback: '', interrupted: false },
        }),
      )
  }
}
