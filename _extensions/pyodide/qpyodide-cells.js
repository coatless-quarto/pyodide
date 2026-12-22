// quarto-pyodide cells: the DOM for interactive, output and setup cells, and
// the glue between a cell, the engine's run queue and the output renderer.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  qpyodide.RESTART_NOTICE =
    'Stopped. Python was restarted, so variables from earlier cells were cleared. Setup cells were run again.'

  const STOP_TITLE_INTERRUPT = 'Stop'
  const STOP_TITLE_RESTART = 'Stop (restarts Python and clears variables)'
  const COPY_CONFIRM_MS = 2000

  /** The options the engine's run() takes, from a cell's string options. */
  qpyodide.runOptionsFor = function runOptionsFor(options) {
    const number = (value) => {
      if (value === undefined || value === null || String(value).trim() === '') return null
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : null
    }
    return {
      label: options.label,
      warning: String(options.warning) !== 'false',
      figWidth: number(options['fig-width']),
      figHeight: number(options['fig-height']),
      dpi: number(options.dpi),
    }
  }

  function element(tag, { id, className, text, attributes = {} } = {}) {
    const node = document.createElement(tag)
    if (id) node.id = id
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
    return node
  }

  function icon(className) {
    return element('i', { className, attributes: { 'aria-hidden': 'true' } })
  }

  function iconButton(id, className, iconClass, label) {
    const button = element('button', { id, className: `qpyodide-button ${className}`, attributes: { type: 'button', 'aria-label': label } })
    button.title = label
    button.appendChild(icon(iconClass))
    return button
  }

  function placeholder() {
    const card = element('div', { className: 'qpyodide-placeholder' })
    const spinner = element('span', { className: 'qpyodide-icon-spinner', attributes: { 'aria-hidden': 'true' } })
    card.append(icon('fa-brands fa-python qpyodide-icon-python'), spinner, element('span', { text: 'Loading Python…' }))
    return card
  }

  function addClasses(node, classes) {
    for (const name of String(classes || '').split(/\s+/)) {
      if (name) node.classList.add(name)
    }
  }

  // One observer for every editor on the page. Editors are created the first
  // time their cell comes within 200px of the viewport, so a page with many
  // cells does not build dozens of Monaco instances up front.
  let lazyObserver = null
  const lazyTargets = new Map()

  function whenNearViewport(target, callback) {
    if (typeof IntersectionObserver !== 'function') {
      callback()
      return
    }
    if (!lazyObserver) {
      lazyObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const run = lazyTargets.get(entry.target)
          lazyTargets.delete(entry.target)
          lazyObserver.unobserve(entry.target)
          if (run) run()
        }
      }, { rootMargin: '200px' })
    }
    lazyTargets.set(target, callback)
    lazyObserver.observe(target)
  }

  const RESTORED_STATUS = 'Showing your saved edits'

  /**
   * Keeps a reader's edits to one cell in the browser, by page and label.
   * The author's code is stored alongside: once it changes, the old edit no
   * longer applies and is ignored. Browsers can block or fill up storage;
   * the cell then works without saving.
   */
  class SavedEdit {
    constructor(label, original, enabled) {
      const page = location.pathname.replace(/\/index\.html$/, '/')
      this.key = `quarto-pyodide:${page}:${label}`
      this.original = original
      this.enabled = enabled
    }

    load() {
      if (!this.enabled) return null
      try {
        const saved = JSON.parse(localStorage.getItem(this.key))
        return saved && saved.original === this.original && typeof saved.code === 'string' ? saved.code : null
      } catch {
        return null
      }
    }

    save(code) {
      if (!this.enabled) return
      try {
        // Running the last line adds an empty one below it; not an edit.
        if (code.trimEnd() === this.original.trimEnd()) localStorage.removeItem(this.key)
        else localStorage.setItem(this.key, JSON.stringify({ original: this.original, code }))
      } catch {
        // Not saved.
      }
    }
  }

  /** What every kind of cell shares: options, an output area and a run helper. */
  class Cell {
    constructor({ id, code, options }, engine) {
      this.id = id
      this.originalCode = code
      this.options = options
      this.engine = engine
      this.pending = null
    }

    get label() {
      return this.options.label
    }

    /** Ask the engine to run `code`; null if this cell already has a run waiting or going. */
    execute(code, hooks, { front = false, onStart } = {}) {
      if (this.pending) return null
      const state = { done: false, handle: null }
      this.pending = state
      this.renderer.clear()
      hooks.onPending?.()

      const handlers = {
        onQueued: () => hooks.onQueued?.(),
        onPackages: (names) => hooks.onPackages?.(names),
        onLoaded: () => hooks.onLoaded?.(),
        onStart: () => {
          qpyodide.history?.log(this.label, code)
          hooks.onStart?.()
          onStart?.()
        },
        onInput: (prompt, reply) => hooks.onInput?.(prompt, reply),
        onStream: (name, text) => this.renderer.stream(name, text),
        onDisplay: (data, metadata) => this.renderer.display(data, metadata),
        onDone: (result) => {
          state.done = true
          if (this.pending === state) this.pending = null
          this.renderer.flush()
          this.renderer.endInput()
          if (result.error) this.renderer.error(result.error)
          if (result.restarted) this.renderer.notice(qpyodide.RESTART_NOTICE)
          hooks.onDone?.(result)
        },
      }

      // Only cells that show their output from the start can ask for input.
      const options = { ...qpyodide.runOptionsFor(this.options), input: Boolean(hooks.onInput) }
      state.handle = this.engine.run(code, options, handlers, front ? { front: true } : {})
      return state.handle
    }
  }

  class InteractiveCell extends Cell {
    constructor(cellData, engine) {
      super(cellData, engine)
      this.editor = null
      this.editorPromise = null
      this.ticker = null
      this.savedEdit = new SavedEdit(
        this.label,
        this.originalCode,
        this.options['save-edits'] !== 'false' && this.options['read-only'] !== 'true',
      )
      const restored = this.savedEdit.load()
      // What the cell holds until its editor exists.
      this.initialCode = restored ?? this.originalCode
      this.build()
      if (restored !== null) this.setStatus(RESTORED_STATUS)
      whenNearViewport(this.editorArea, () => this.ensureEditor())
    }

    build() {
      const id = this.id
      const root = element('div', { id: `qpyodide-interactive-area-${id}`, className: 'qpyodide-interactive-area' })
      addClasses(root, this.options.classes)
      root.dataset.id = this.label

      const toolbar = element('div', { className: 'qpyodide-editor-toolbar' })
      const left = element('div', { className: 'qpyodide-editor-toolbar-left-buttons' })
      const right = element('div', { className: 'qpyodide-editor-toolbar-right-buttons' })

      this.runButton = element('button', {
        id: `qpyodide-button-run-${id}`,
        className: 'qpyodide-button qpyodide-button-run',
        attributes: { type: 'button' },
      })
      this.runButton.title = 'Run code (Shift + Enter)'
      this.runButton.append(icon('fa-solid fa-play qpyodide-icon-run-code'), ' ', element('span', { text: 'Run Code' }))
      this.runButton.addEventListener('click', () => this.run())

      this.stopButton = iconButton(`qpyodide-button-stop-${id}`, 'qpyodide-button-stop', 'fa-solid fa-stop', 'Stop')
      this.stopButton.title = this.engine.canInterrupt ? STOP_TITLE_INTERRUPT : STOP_TITLE_RESTART
      this.stopButton.hidden = true
      this.stopButton.addEventListener('click', () => this.stop())

      this.status = element('span', {
        id: `qpyodide-cell-status-${id}`,
        className: 'qpyodide-cell-status',
        attributes: { 'aria-live': 'polite' },
      })

      const reset = iconButton(`qpyodide-button-reset-${id}`, 'qpyodide-button-reset', 'fa-solid fa-arrows-rotate', 'Reset code')
      reset.addEventListener('click', () => this.reset())

      this.copyButton = iconButton(`qpyodide-button-copy-${id}`, 'qpyodide-button-copy', 'fa-regular fa-copy', 'Copy code')
      this.copyButton.addEventListener('click', () => this.copy())

      left.append(this.runButton, this.stopButton, this.status)
      right.append(reset, this.copyButton)
      toolbar.append(left, right)

      this.editorArea = element('div', { id: `qpyodide-editor-${id}`, className: 'qpyodide-editor' })
      this.editorPlaceholder = element('pre', { className: 'qpyodide-editor-placeholder', text: this.initialCode })
      this.editorArea.appendChild(this.editorPlaceholder)

      this.output = element('div', {
        id: `qpyodide-output-${id}`,
        className: 'qpyodide-output',
        attributes: { 'aria-live': 'polite' },
      })
      this.renderer = new qpyodide.OutputRenderer(this.output, this.options)

      root.append(toolbar, this.editorArea, this.output)
      this.element = root
    }

    ensureEditor() {
      if (this.editorPromise) return this.editorPromise
      this.editorPromise = Promise.resolve()
        .then(() => qpyodide.createEditor(this.editorArea, {
          code: this.initialCode,
          options: this.options,
          onChange: (code) => this.savedEdit.save(code),
          onRunAll: (code) => this.run(code),
          onRunSelection: (code) => this.run(code),
        }))
        .then((editor) => {
          this.editor = editor
          this.editorPlaceholder.remove()
          return editor
        })
        .catch((error) => {
          // Without Monaco the cell still runs the code it shows.
          console.warn(`quarto-pyodide: the editor for ${this.label} could not be created.`, error)
          return null
        })
      return this.editorPromise
    }

    get code() {
      return this.editor ? this.editor.getValue() : this.initialCode
    }

    setStatus(text, { waiting = false } = {}) {
      this.status.textContent = text
      this.status.classList.toggle('qpyodide-cell-status-waiting', waiting)
    }

    onScreen() {
      const { top, bottom } = this.element.getBoundingClientRect()
      return bottom > 0 && top < window.innerHeight
    }

    stopTicker() {
      if (this.ticker !== null) clearInterval(this.ticker)
      this.ticker = null
    }

    run(code = this.code, { front = false, onStart, startup = false } = {}) {
      let started = null
      // "Loading pandas…" stays up until the packages have loaded; the
      // running time then takes over.
      let loading = false
      let waiting = false
      const showElapsed = () => {
        const seconds = Math.floor((Date.now() - started) / 1000)
        if (seconds >= 1) this.setStatus(`Running… ${seconds} s`)
      }
      return this.execute(code, {
        onPending: () => {
          this.runButton.disabled = true
          this.stopButton.hidden = false
          this.setStatus('')
        },
        onQueued: () => {
          this.setStatus(this.engine.state === 'starting' ? 'Waiting for Python to start…' : 'Queued')
        },
        onPackages: (names) => {
          loading = true
          this.setStatus(`Loading ${names.join(', ')}…`)
        },
        onLoaded: () => {
          loading = false
          if (started !== null) showElapsed()
        },
        onStart: () => {
          this.setStatus('')
          started = Date.now()
          this.stopTicker()
          this.ticker = setInterval(() => {
            if (!loading && !waiting) showElapsed()
          }, 1000)
        },
        onInput: (prompt, reply) => {
          waiting = true
          this.setStatus('Waiting for input', { waiting: true })
          // Go to the box, unless the reader is busy elsewhere on the page or
          // did not start this run.
          const active = document.activeElement
          const focus = !startup && (!active || active.contains(this.element) || this.element.contains(active))
          const line = this.renderer.input(prompt, (text) => {
            waiting = false
            this.setStatus('')
            if (started !== null) showElapsed()
            reply(text)
          }, { focus })
          // The question can be below the fold, under a long cell. Slides stay
          // put: scrolling inside one shifts the whole deck.
          if (focus && this.onScreen() && !this.element.closest('.reveal')) line.scrollIntoView?.({ block: 'nearest' })
        },
        onDone: (result) => {
          this.stopTicker()
          this.runButton.disabled = false
          this.stopButton.hidden = true
          if (result.stopped) this.setStatus('Stopped')
          else if (result.error) this.setStatus('Error')
          else this.setStatus(`Done in ${(result.elapsedMs / 1000).toFixed(1)} s`)
        },
      }, { front, onStart })
    }

    stop() {
      this.pending?.handle?.stop()
    }

    reset() {
      this.initialCode = this.originalCode
      this.editorPlaceholder.textContent = this.originalCode
      this.editor?.setValue(this.originalCode)
      this.savedEdit.save(this.originalCode)
      if (this.status.textContent === RESTORED_STATUS) this.setStatus('')
    }

    copy() {
      const clipboard = navigator.clipboard
      if (!clipboard) return
      clipboard.writeText(this.code || '').then(() => {
        this.copyButton.replaceChildren(icon('fa-solid fa-check'))
        clearTimeout(this.copyTimer)
        this.copyTimer = setTimeout(() => {
          this.copyButton.replaceChildren(icon('fa-regular fa-copy'))
        }, COPY_CONFIRM_MS)
      }, () => {})
    }

    runStartup({ front = false, onStart } = {}) {
      if (this.options.autorun !== 'true') return null
      return this.run(this.code, { front, onStart, startup: true })
    }
  }

  /** Runs once at startup; the reader sees only its output. */
  class OutputCell extends Cell {
    constructor(cellData, engine) {
      super(cellData, engine)
      const root = element('div', { id: `qpyodide-output-area-${this.id}`, className: 'qpyodide-output-area' })
      addClasses(root, this.options.classes)
      root.dataset.id = this.label
      this.placeholder = placeholder()
      this.output = element('div', { id: `qpyodide-output-${this.id}`, className: 'qpyodide-output' })
      this.renderer = new qpyodide.OutputRenderer(this.output, this.options)
      root.append(this.placeholder, this.output)
      this.element = root
    }

    runStartup({ front = false, onStart } = {}) {
      return this.execute(this.originalCode, {
        onDone: () => this.placeholder.remove(),
      }, { front, onStart })
    }
  }

  /** Runs at startup and after every restart; shows nothing unless it fails. */
  class SetupCell extends Cell {
    constructor(cellData, engine) {
      super(cellData, engine)
      const root = element('div', { id: `qpyodide-setup-area-${this.id}`, className: 'qpyodide-setup-area' })
      addClasses(root, this.options.classes)
      root.dataset.id = this.label
      this.placeholder = placeholder()
      this.output = element('div', { id: `qpyodide-output-${this.id}`, className: 'qpyodide-output' })
      this.renderer = new qpyodide.OutputRenderer(this.output, { ...this.options, results: 'hide' })
      root.append(this.placeholder, this.output)
      this.element = root
    }

    runStartup({ front = false, onStart } = {}) {
      return this.execute(this.originalCode, {
        onDone: (result) => {
          this.placeholder.remove()
          this.element.hidden = !result.error
        },
      }, { front, onStart })
    }
  }

  qpyodide.createCell = function createCell(cellData, engine) {
    switch (cellData.options.context) {
      case 'setup':
        return new SetupCell(cellData, engine)
      case 'output':
        return new OutputCell(cellData, engine)
      default:
        return new InteractiveCell(cellData, engine)
    }
  }
})()
