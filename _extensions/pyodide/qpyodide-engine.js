// quarto-pyodide engine client.
//
// Owns the worker that hosts Pyodide (qpyodide-worker.js): starts it, queues
// cell runs and sends them one at a time, routes each run's output back to the
// cell that asked for it, and stops a run either by interrupting Python (when
// the page is cross-origin isolated) or by replacing the worker.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  /** Start the worker source as a module worker without a separate file. */
  // Every restart starts a new worker from the same source, so each source
  // gets one blob URL for the life of the page rather than one per restart.
  const blobUrls = new Map()

  // On a page opened from disk, Chrome refuses a module worker from a blob URL
  // but starts one that carries its source in the URL.
  const urlOf = (source) => (location.protocol === 'file:'
    ? `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`
    : URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))

  qpyodide.createBlobWorker = function createBlobWorker(source) {
    let url = blobUrls.get(source)
    if (url === undefined) {
      url = urlOf(source)
      blobUrls.set(source, url)
    }
    return new Worker(url, { type: 'module', name: 'quarto-pyodide' })
  }

  // How often a stuck download may start Python afresh before it is left to finish.
  const MAX_STUCK = 2

  const reasonOf = (error) => (error && error.message) || String(error)

  const startupError = (reason) => ({ name: 'StartupError', message: reason, traceback: '', interrupted: false })

  class PyodideEngine {
    constructor({
      indexURL,
      homeDir,
      packages = [],
      workerSource,
      runtimeSource,
      helpSource = '',
      exercisesSource = '',
      createWorker = qpyodide.createBlobWorker,
      isolated = globalThis.crossOriginIsolated === true,
      now = () => performance.now(),
    }) {
      this.indexURL = indexURL
      this.homeDir = homeDir
      this.packages = packages
      this.workerSource = workerSource
      this.runtimeSource = runtimeSource
      this.helpSource = helpSource
      this.exercisesSource = exercisesSource
      this.createWorker = createWorker
      this.now = now
      this.canInterrupt = isolated === true && typeof SharedArrayBuffer === 'function'

      this.state = 'idle'
      this.info = null
      this.fatalReason = null
      this.onFirstUse = null

      this.worker = null
      this.generation = 0
      this.interruptView = null
      // How many workers in a row gave up on a stuck download.
      this.stuck = 0

      this.queue = []
      this.active = null
      this.asking = false
      this.nextId = 1
      // Who waits for the text of a table, by the number they asked with.
      this.copies = new Map()
      // How many times readers have run a cell since Python started.
      this.runCount = 0
      this.listeners = { status: [], ready: [], fatal: [], restarting: [], ran: [], variables: [], part: [] }
    }

    on(event, handler) {
      this.listeners[event].push(handler)
      return this
    }

    emit(event, ...args) {
      for (const handler of this.listeners[event]) handler(...args)
    }

    start() {
      this.spawn(false)
    }

    /** Leave it to `onFirstUse` to start Python, which is called when there is something to run. */
    startOnUse(onFirstUse) {
      this.onFirstUse = onFirstUse
    }

    /** Python is about to be needed. */
    use() {
      const { onFirstUse } = this
      this.onFirstUse = null
      onFirstUse?.()
    }

    /** Replace the worker. A running cell is stopped; queued cells wait for the new one. */
    restart() {
      if (this.onFirstUse) return
      this.runCount = 0
      this.emit('restarting')
      const active = this.active
      this.terminateWorker()
      if (active) {
        this.finish(active, { ok: false, error: null, stopped: true, restarted: true })
      }
      this.spawn(true)
      this.announceQueue()
    }

    run(code, options = {}, handlers = {}, { front = false } = {}) {
      this.use()
      const record = {
        id: this.nextId++,
        code,
        options,
        handlers,
        front,
        startedAt: null,
        // How long the run has spent on each thing, and what it is doing now.
        spent: { running: 0, installing: 0, waiting: 0 },
        doing: 'running',
        since: null,
        ahead: null,
        interruptRequested: false,
        finished: false,
      }
      record.done = new Promise((resolve) => {
        record.resolve = resolve
      })
      const handle = { id: record.id, stop: () => this.stop(record), done: record.done }

      if (this.state === 'failed') {
        this.finish(record, { ok: false, error: startupError(this.fatalReason), stopped: false, restarted: false })
        return handle
      }

      if (front) {
        const index = this.queue.findIndex((queued) => !queued.front)
        this.queue.splice(index === -1 ? this.queue.length : index, 0, record)
      } else {
        this.queue.push(record)
      }

      this.pump()
      this.announceQueue()
      return handle
    }

    /** Ask for a list of the variables. It arrives as a `variables` event, after what is running. */
    requestVariables() {
      if (this.state !== 'ready' || this.asking) return
      this.worker.postMessage({ type: 'variables' })
      // Every open list on the page asks after a run. One answer is for all.
      this.asking = true
      queueMicrotask(() => { this.asking = false })
    }

    /**
     * Ask for what is in a variable, or inside it at the end of `path`, from the row
     * or item `start` on. It arrives as a `part` event for that `view`.
     */
    requestPart({ view, envir, name, path, start, sort }) {
      if (this.state === 'ready') this.worker.postMessage({ type: 'part', view, envir, name, path, start, sort })
    }

    /** An open table with all its rows, or what is selected in it, as text for a spreadsheet. */
    copyTable({ envir, name, path, sort, copied }) {
      return new Promise((resolve, reject) => {
        const id = this.nextId
        this.nextId += 1
        this.copies.set(id, { resolve, reject })
        this.worker.postMessage({ type: 'copy', id, envir, name, path, sort, ...copied })
      })
    }

    // ---------------------------------------------------------------------

    /** Tell queued runs how many are ahead of them, whenever that changes. */
    announceQueue() {
      const running = this.active ? 1 : 0
      this.queue.forEach((record, index) => {
        const ahead = index + running
        if (record.ahead === ahead) return
        record.ahead = ahead
        record.handlers.onQueued?.(ahead)
      })
    }

    /** Count time towards something else from now on. */
    switchTo(record, doing) {
      const now = this.now()
      record.spent[record.doing] += now - record.since
      record.doing = doing
      record.since = now
    }

    spawn(restarted) {
      this.generation += 1
      const generation = this.generation
      this.state = 'starting'
      this.info = null

      let worker
      try {
        worker = this.createWorker(this.workerSource)
      } catch (error) {
        this.failStartup(reasonOf(error))
        return
      }
      this.worker = worker

      const interruptBuffer = this.canInterrupt ? new SharedArrayBuffer(4) : null
      this.interruptView = interruptBuffer ? new Int32Array(interruptBuffer) : null

      worker.onmessage = (event) => {
        if (generation === this.generation) this.handleMessage(event.data, restarted)
      }
      worker.onerror = (event) => {
        if (generation !== this.generation || this.state !== 'starting') return
        event.preventDefault?.()
        this.failStartup(event.message || 'The Python worker could not be started.')
      }

      worker.postMessage({
        type: 'init',
        indexURL: this.indexURL,
        homeDir: this.homeDir,
        packages: this.packages,
        runtimeSource: this.runtimeSource,
        helpSource: this.helpSource,
        exercisesSource: this.exercisesSource,
        interruptBuffer,
        mayStartAgain: this.stuck < MAX_STUCK,
      })
    }

    terminateWorker() {
      // Anything the old worker still sends carries an older generation.
      for (const { reject } of this.copies.values()) reject(new Error('Python was restarted.'))
      this.copies.clear()
      this.generation += 1
      if (this.worker) this.worker.terminate()
      this.worker = null
      this.interruptView = null
    }

    handleMessage(message, restarted) {
      switch (message.type) {
        case 'status':
          this.emit('status', message.message)
          break
        case 'ready':
          this.state = 'ready'
          this.stuck = 0
          this.info = {
            pyodideVersion: message.pyodideVersion,
            pythonVersion: message.pythonVersion,
            failedPackages: message.failedPackages || [],
          }
          this.emit('ready', this.info, { restarted })
          this.pump()
          this.announceQueue()
          break
        case 'fatal':
          this.failStartup(message.message)
          break
        case 'stuck':
          this.stuck += 1
          this.terminateWorker()
          this.spawn(restarted)
          break
        case 'variables':
          this.emit('variables', message.variables)
          break
        case 'part':
          this.emit('part', message)
          break
        case 'copy': {
          const { resolve, reject } = this.copies.get(message.id)
          this.copies.delete(message.id)
          if (message.text === null) reject(new Error("Python couldn't copy this table."))
          else resolve(message.text)
          break
        }
        default:
          this.route(message)
      }
    }

    route(message) {
      const record = this.active
      if (!record || message.runId !== record.id) return
      const handlers = record.handlers
      switch (message.type) {
        case 'stream':
          handlers.onStream?.(message.name, message.text)
          break
        case 'display':
          handlers.onDisplay?.(message.data, message.metadata || {})
          break
        case 'verdict':
          handlers.onVerdict?.({ correct: message.correct, message: message.message, detail: message.detail, mistake: message.mistake })
          break
        case 'packages':
          this.switchTo(record, 'installing')
          handlers.onPackages?.(message.names, message.wanted || [])
          break
        case 'slow':
          handlers.onSlow?.()
          break
        case 'loaded':
          this.switchTo(record, 'running')
          handlers.onLoaded?.()
          break
        case 'input':
          this.switchTo(record, 'waiting')
          handlers.onInput?.(message.prompt, (text) => {
            if (this.active !== record) return
            this.switchTo(record, 'running')
            this.worker.postMessage({ type: 'input', runId: record.id, text })
          })
          break
        case 'done': {
          const error = message.error || null
          this.finish(record, {
            ok: error === null,
            error,
            stopped: Boolean(error && error.interrupted),
            restarted: false,
          })
          // Before the next run starts.
          this.emit('ran')
          this.pump()
          this.announceQueue()
          break
        }
      }
    }

    failStartup(reason) {
      if (this.state === 'failed') return
      this.terminateWorker()
      this.state = 'failed'
      this.fatalReason = reason
      this.emit('fatal', reason)
      const pending = [this.active, ...this.queue].filter(Boolean)
      this.queue = []
      for (const record of pending) {
        this.finish(record, { ok: false, error: startupError(reason), stopped: false, restarted: false })
      }
    }

    pump() {
      if (this.state !== 'ready' || this.active || this.queue.length === 0) return
      const record = this.queue.shift()
      this.active = record
      // A Stop that landed just as the previous run finished must not
      // interrupt this one.
      if (this.interruptView) Atomics.store(this.interruptView, 0, 0)
      record.startedAt = this.now()
      record.since = record.startedAt
      record.handlers.onStart?.()
      const {
        label = '', warning = true, figWidth = null, figHeight = null, dpi = null,
        input = false, envir = null, exercise = false, solution = null, checks = null, mistakes = null,
        setup = null, inherit = true, part = false,
      } = record.options
      this.worker.postMessage({
        type: 'run',
        runId: record.id,
        code: record.code,
        label,
        warning,
        figWidth,
        figHeight,
        dpi,
        pixelRatio: globalThis.devicePixelRatio || 1,
        input,
        envir,
        exercise,
        solution,
        checks,
        mistakes,
        setup,
        inherit,
        part,
      })
    }

    stop(record) {
      if (record.finished) return
      if (record !== this.active) {
        this.queue = this.queue.filter((queued) => queued !== record)
        this.finish(record, { ok: false, error: null, stopped: true, restarted: false })
        this.announceQueue()
        return
      }
      // Python checks for an interrupt between bytecodes, and finishes an import
      // first. If it is stuck in native code or waiting on a download, a second
      // Stop replaces the worker.
      if (this.canInterrupt && this.interruptView && !record.interruptRequested) {
        record.interruptRequested = true
        record.handlers.onStopping?.()
        Atomics.store(this.interruptView, 0, 2)
        // The flag cannot stop Pyodide's package loader; the worker cancels a
        // run that is still loading packages itself.
        this.worker.postMessage({ type: 'cancel', runId: record.id })
        return
      }
      this.restart()
    }

    finish(record, result) {
      if (record.finished) return
      record.finished = true
      if (this.active === record) this.active = null
      if (record.startedAt !== null) this.switchTo(record, record.doing)
      const full = { ...result, elapsedMs: record.spent.running, installMs: record.spent.installing }
      record.handlers.onDone?.(full)
      record.resolve(full)
    }
  }

  qpyodide.PyodideEngine = PyodideEngine
})()
