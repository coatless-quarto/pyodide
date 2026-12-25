// quarto-pyodide cells: the DOM for interactive, output and setup cells, and
// the glue between a cell, the engine's run queue and the output renderer.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  qpyodide.RESTART_NOTICE =
    'Stopped. Python was restarted, so variables from earlier cells were cleared. Setup cells were run again.'

  const STOP_TITLE_INTERRUPT = 'Stop'
  const STOP_TITLE_RESTART = 'Stop (restarts Python and clears variables)'
  const STOP_TITLE_QUEUED = 'Take this cell out of the queue'
  const COPY_CONFIRM_MS = 2000
  // Cells quicker than this never show that they were busy.
  const ACTIVITY_DELAY_MS = 400
  const TICK_MS = 250

  /** "12 ms", "3.4 s", "2 min 5 s". */
  qpyodide.formatDuration = function formatDuration(ms) {
    if (Math.round(ms) < 100) return `${Math.round(ms)} ms`
    if (Math.round(ms / 100) < 600) return `${(ms / 1000).toFixed(1)} s`
    const seconds = Math.round(ms / 1000)
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
  }

  function listNames(names) {
    if (names.length > 4) return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('')
  }

  /**
   * What to say while `names` install. `wanted` are the ones the cell imports;
   * readers may never have heard of the others, so those are only counted.
   */
  qpyodide.describePackages = function describePackages(names, wanted) {
    const shown = wanted.length ? wanted : names
    const rest = names.length - shown.length
    const detail = rest ? `and ${rest} ${rest === 1 ? 'package' : 'packages'} ${shown.length === 1 ? 'it needs' : 'they need'}` : ''
    return { text: `Installing ${listNames(shown)}`, detail }
  }

  /** How a run ended, as cells and the history say it. */
  qpyodide.describeResult = function describeResult({ stopped, error, elapsedMs }) {
    if (stopped) return { phase: 'stopped', text: 'Stopped' }
    if (error) return { phase: 'error', text: 'Error', icon: 'xmark' }
    return { phase: 'done', text: qpyodide.formatDuration(elapsedMs), icon: 'check', hiddenPrefix: 'Done in ' }
  }

  qpyodide.fillStatus = function fillStatus(node, { text, icon, hiddenPrefix, title = '' }) {
    node.replaceChildren()
    if (icon) node.append(qpyodide.icon(icon))
    if (hiddenPrefix) node.append(element('span', { className: 'qpyodide-visually-hidden', text: hiddenPrefix }))
    node.append(text)
    node.title = title
  }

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
      envir: options.envir || null,
      exercise: options.exercise === 'true',
      inherit: options.inherit !== 'false',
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

  function iconButton(id, className, iconName, label) {
    const button = element('button', { id, className: `qpyodide-button ${className}`, attributes: { type: 'button', 'aria-label': label } })
    button.title = label
    button.appendChild(qpyodide.icon(iconName))
    return button
  }

  function placeholder() {
    const card = element('div', { className: 'qpyodide-placeholder' })
    const spinner = element('span', { className: 'qpyodide-icon-spinner', attributes: { 'aria-hidden': 'true' } })
    card.append(qpyodide.icon('python'), spinner, element('span', { text: 'Loading Python…' }))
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

  // Starting Monaco and building an editor each hold up scrolling and typing,
  // on slower computers for a few tenths of a second. So they wait until the
  // browser has nothing else to do, one step at a time.
  const editorQueue = []
  let buildingEditors = false

  function browserIdle() {
    return new Promise((resolve) => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(resolve, { timeout: 3000 })
      else setTimeout(resolve, 0)
    })
  }

  async function buildWhenIdle(build) {
    editorQueue.push(build)
    if (buildingEditors) return
    buildingEditors = true
    await browserIdle()
    // A failure here comes up again, with a warning, for each editor.
    await qpyodide.loadMonaco?.().catch(() => {})
    while (editorQueue.length) {
      await browserIdle()
      await editorQueue.shift()()
    }
    buildingEditors = false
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

  /** What tells R and Python cells apart. `auto` shows it on pages that have both. */
  function languageLogo(choice) {
    const hasR = Boolean(document.querySelector('[id^="qwebr-insertion-location-"]'))
    if (choice === 'false' || (choice !== 'true' && !hasR)) return []
    const logo = element('span', { className: 'qpyodide-language', attributes: { role: 'img', 'aria-label': 'Python' } })
    logo.title = 'Python'
    logo.append(qpyodide.icon('python'))
    return [logo]
  }

  /** What every kind of cell shares: options, an output area and a run helper. */
  class Cell {
    constructor({ id, code, options, solution = null, checks = null, message = null, mistakes = null, setup = null }, engine) {
      this.id = id
      this.originalCode = code
      // What a check of an exercise compares with, or the author's code for it.
      this.solution = solution
      this.checks = checks
      // Wrong answers that have a message of their own.
      this.message = message
      this.mistakes = mistakes
      // What an exercise starts from, which runs out of sight.
      this.setup = setup
      // What the last run found out about the answer, if it was a check.
      this.verdict = null
      this.options = options
      this.engine = engine
      this.pending = null
      // Which run on the page was this cell's last, for cells readers run.
      this.number = null
    }

    get label() {
      return this.options.label
    }

    /** Several plots in a row share one place. Without an editor, all output looks like the rest of the page. */
    groupPlots() {
      if (this.options.context !== 'interactive') return
      // Until the end of a run, the second plot may not be the last.
      qpyodide.groupPlots(this.output, { least: this.pending ? 2 : 3, onChoose: () => this.arrangeOutput() })
    }

    /** Give everything in the output its place, which slides have less of. */
    arrangeOutput() {
      if (qpyodide.fitCell && this.element?.closest('.reveal .slides section')) qpyodide.fitCell(this)
      else this.groupPlots()
    }

    /**
     * Ask the engine to run `code`; null if this cell already has a run waiting or going.
     * After a `slider` moved, what the cell shows stays until there is something new.
     */
    execute(code, hooks, { front = false, onStart, check = false, part = false, slider = false } = {}) {
      if (this.pending) return null
      const state = { done: false, handle: null }
      this.pending = state
      this.renderer.onLate = () => this.arrangeOutput()
      hooks.onPending?.()

      // Output from the last run stays until this one starts.
      let cleared = false
      const clear = () => {
        if (cleared) return
        cleared = true
        // Hold the height meanwhile, so the page doesn't jump.
        this.output.style.minHeight = `${this.output.offsetHeight || 0}px`
        this.renderer.clear()
        qpyodide.clearPlots?.(this)
      }

      let entry = null
      const handlers = {
        onQueued: (ahead) => hooks.onQueued?.(ahead),
        onPackages: (names, wanted) => hooks.onPackages?.(names, wanted),
        onSlow: () => hooks.onSlow?.(),
        onLoaded: () => hooks.onLoaded?.(),
        onStopping: () => hooks.onStopping?.(),
        onStart: () => {
          if (!slider) clear()
          // Moves in a row count as one run.
          const again = slider && this.engine.slidBy === this
          this.engine.slidBy = slider ? this : null
          hooks.onStart?.({ again })
          entry = again ? qpyodide.history?.again(this.lastEntry, code) : qpyodide.history?.log(this.label, code, {
            number: this.number,
            context: this.options.context,
            target: this.element?.id,
            hidden: this.options.history === 'false',
            part,
          })
          this.lastEntry = entry
          onStart?.()
        },
        onInput: (prompt, reply) => {
          clear()
          hooks.onInput?.(prompt, reply)
          this.arrangeOutput()
        },
        onStream: (name, text) => {
          clear()
          this.renderer.stream(name, text)
          this.arrangeOutput()
        },
        onDisplay: (data, metadata) => {
          clear()
          this.renderer.display(data, metadata)
          this.arrangeOutput()
        },
        onVerdict: (verdict) => hooks.onVerdict?.(verdict),
        onDone: (result) => {
          state.done = true
          if (this.pending === state) this.pending = null
          if (slider ? !result.stopped || result.restarted : result.error || result.restarted) clear()
          this.output.style.minHeight = ''
          this.renderer.flush()
          this.renderer.endInput()
          if (result.error) this.renderer.error(result.error)
          if (result.restarted) this.renderer.notice(qpyodide.RESTART_NOTICE)
          this.renderer.finish()
          if (entry) qpyodide.history.finish(entry, result)
          hooks.onDone?.(result)
          this.arrangeOutput()
        },
      }

      // Only cells that show their output from the start can ask for input.
      const options = {
        ...qpyodide.runOptionsFor(this.options),
        solution: check ? this.solution : null,
        checks: check ? this.checks : null,
        mistakes: (check && this.mistakes?.map(({ code }) => code)) || null,
        setup: this.setup?.map(({ label, code }) => [label, code]) ?? null,
        part,
        input: Boolean(hooks.onInput),
      }
      state.handle = this.engine.run(code, options, handlers, front ? { front: true } : {})
      return state.handle
    }
  }

  class InteractiveCell extends Cell {
    constructor(cellData, engine) {
      super(cellData, engine)
      this.showLanguageLogo = cellData.showLanguageLogo
      // Numbers in the code that readers can drag. See qpyodide-sliders.js.
      this.sliders = cellData.sliders?.length ? qpyodide.addSliders(this, cellData.sliders) : null
      this.editor = null
      this.editorPromise = null
      // What the cell is doing: idle, queued, installing, running, waiting,
      // then done, error, stopped, or skipped if it was withdrawn from the
      // queue. `onPhase` hears about every change.
      this.phase = 'idle'
      this.onPhase = null
      // The list of what is in the cell's environment, if it has one of its own.
      this.variables = null
      this.activityText = ''
      this.ticker = null
      this.ranMs = 0
      this.runningSince = null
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
      this.showReset(this.initialCode)
      this.sliders?.show(this.initialCode)
      whenNearViewport(this.editorArea, () => buildWhenIdle(() => this.ensureEditor()))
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
      this.runButton.append(qpyodide.icon('play'), ' ', element('span', { text: 'Run' }))
      this.runButton.addEventListener('click', () => this.run())

      this.stopButton = iconButton(`qpyodide-button-stop-${id}`, 'qpyodide-button-stop', 'stop', 'Stop')
      this.stopButton.append(element('span', { text: 'Stop' }))
      this.stopButton.title = this.stopTitle
      this.stopButton.addEventListener('click', () => this.stop())

      // Shows under the code while the cell is busy, where its output will be.
      this.activity = element('div', { id: `qpyodide-activity-${id}`, className: 'qpyodide-activity' })
      this.activity.hidden = true
      this.activityMessage = element('span', { className: 'qpyodide-activity-message', attributes: { 'aria-live': 'polite' } })
      // Apart from the message, so screen readers don't read out every second.
      this.activityTime = element('span', { className: 'qpyodide-activity-time' })
      this.activity.append(
        element('span', { className: 'qpyodide-icon-spinner', attributes: { 'aria-hidden': 'true' } }),
        this.activityMessage,
        this.activityTime,
        this.stopButton,
      )

      this.status = element('span', {
        id: `qpyodide-cell-status-${id}`,
        className: 'qpyodide-cell-status',
        attributes: { 'aria-live': 'polite' },
      })

      this.resetButton = iconButton(`qpyodide-button-reset-${id}`, 'qpyodide-button-reset', 'rotate-left', 'Reset code')
      this.resetButton.append(element('span', { text: 'Reset' }))
      this.resetButton.title = 'Go back to the original code'
      this.resetButton.addEventListener('click', () => this.reset())

      this.copyButton = iconButton(`qpyodide-button-copy-${id}`, 'qpyodide-button-copy', 'copy', 'Copy code')
      this.copyButton.addEventListener('click', () => this.copy())

      this.runNumber = element('span', { className: 'qpyodide-run-number' })
      // A restart clears the variables those runs left behind.
      this.engine.on('restarting', () => {
        this.engine.slidBy = null
        this.showNumber(null)
      })

      left.append(...languageLogo(this.showLanguageLogo), this.runButton, this.runNumber, this.status)
      // Authors can leave the expanded view out of the page.
      const expandButton = qpyodide.expandButton?.(root) ?? []
      right.append(...this.environmentTag(), this.resetButton, this.copyButton, ...expandButton)
      toolbar.append(left, right)

      this.editorArea = element('div', { id: `qpyodide-editor-${id}`, className: 'qpyodide-editor' })
      this.editorPlaceholder = element('pre', { className: 'qpyodide-editor-placeholder', text: this.initialCode })
      this.editorPlaceholder.style.fontSize = `${Number(this.options['editor-font-scale']) || 1}em`
      // A reader who wants to type doesn't wait for the browser to be idle.
      this.editorPlaceholder.addEventListener('click', async () => (await this.ensureEditor())?.focus())
      this.editorArea.appendChild(this.editorPlaceholder)

      this.output = element('div', {
        id: `qpyodide-output-${id}`,
        className: 'qpyodide-output',
        attributes: { 'aria-live': 'polite' },
      })
      this.renderer = new qpyodide.OutputRenderer(this.output, this.options)

      root.append(toolbar, ...(this.variables ? [this.variables.root] : []), ...(this.sliders ? [this.sliders.root] : []), this.editorArea, this.activity, this.output)
      this.element = root
      // Exercises that can be checked have these. See qpyodide-exercises.js.
      this.checkButton = null
      this.showVerdict = null
      if (this.options.exercise === 'true') {
        qpyodide.addHelp(this)
        qpyodide.addCheck(this)
      }
    }

    /** Whether the reader can start a run. */
    setRunnable(runnable) {
      this.runButton.disabled = !runnable
      if (this.checkButton) this.checkButton.disabled = !runnable
    }

    /** A button for the variables of the cell, if they aren't shared by all. */
    environmentTag() {
      const { envir } = this.options
      if (!envir || envir === 'global') return []
      const tag = iconButton(`qpyodide-button-envir-${this.id}`, 'qpyodide-button-envir', 'table', `Environment ${envir}`)
      tag.title = `This cell keeps its variables in the environment “${envir}”. Click to view them.`
      this.variables = this.listVariables({ id: `qpyodide-variables-${this.id}`, tag })
      return [tag]
    }

    /** A list of the variables that the code can use. `tag` is the button that opens it. */
    listVariables({ id, tag }) {
      const { envir = 'global', inherit } = this.options
      const variables = new qpyodide.CellVariables(this.engine, {
        id,
        tag,
        envir: envir === 'global' ? '' : envir,
        prepared: Boolean(this.setup),
        inherit: inherit !== 'false',
      })
      if (this.options['read-only'] !== 'true') variables.adder = () => ({ add: (code) => this.addCode(code) })
      return variables
    }

    /** Number the cell's last run, as Jupyter does. */
    showNumber(count) {
      this.number = count
      this.runNumber.title = count ? `Run ${count} since Python started` : ''
      this.runNumber.replaceChildren(...(count
        ? [element('span', { className: 'qpyodide-visually-hidden', text: 'Run ' }), `[${count}]`]
        : []))
    }

    ensureEditor() {
      if (this.editorPromise) return this.editorPromise
      this.editorPromise = Promise.resolve()
        .then(() => qpyodide.createEditor(this.editorArea, {
          code: this.initialCode,
          options: this.options,
          onChange: (code) => this.followCode(code),
          onRunAll: (code) => this.run(code),
          onRunSelection: (code) => this.run(code, { part: true }),
        }))
        .then((editor) => {
          this.editor = editor
          // A slider may have moved in the meantime.
          if (editor.getValue() !== this.initialCode) editor.setValue(this.initialCode)
          this.editorPlaceholder.remove()
          qpyodide.expandedView?.update()
          return editor
        })
        .catch((error) => {
          // Without Monaco the cell still runs the code it shows.
          console.warn(`quarto-pyodide: the editor for ${this.label} could not be created.`, error)
          return null
        })
      return this.editorPromise
    }

    /** Note a change to the code, wherever it comes from. */
    followCode(code) {
      qpyodide.expandedView?.update()
      this.savedEdit.save(code)
      this.showReset(code)
      this.sliders?.show(code)
    }

    get code() {
      return this.editor ? this.editor.getValue() : this.initialCode
    }

    /**
     * Whether code can go here: the reader may type, and the cell isn't in a tab, a
     * callout or a panelize block that shows something else.
     */
    get takesCode() {
      return this.options['read-only'] !== 'true' && !this.element.closest('[hidden]:not(section), .tab-pane:not(.active), .collapse:not(.show)')
    }

    /** Add a line at the end of the code. */
    async addCode(code) {
      await this.editCode((model) => {
        const { endLineNumber, endColumn } = model.getFullModelRange()
        const range = { startLineNumber: endLineNumber, startColumn: endColumn, endLineNumber, endColumn }
        return { range, text: (model.getLineContent(endLineNumber).trim() ? '\n' : '') + code }
      })
    }

    /** Put other code in the place of what is there, and go there. */
    async replaceCode(code) {
      const slide = this.element.closest('.reveal .slides section')
      if (slide) {
        const { h, v } = Reveal.getIndices(slide)
        Reveal.slide(h, v)
      } else {
        this.editorArea.scrollIntoView({ block: 'center' })
      }
      await this.editCode((model) => ({ range: model.getFullModelRange(), text: code }))
    }

    /**
     * Put `text` in the place of a part of the code, without going there. This also
     * works for code that readers can't edit.
     */
    replacePart({ start, end }, text) {
      if (!this.editor) {
        this.initialCode = this.initialCode.slice(0, start) + text + this.initialCode.slice(end)
        this.editorPlaceholder.textContent = this.initialCode
        this.followCode(this.initialCode)
        return
      }
      const model = this.editor.getModel()
      const [from, to] = [model.getPositionAt(start), model.getPositionAt(end)]
      const range = { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column }
      model.pushEditOperations([], [{ range, text }], () => null)
    }

    /** Let Undo stop here. */
    markStep() {
      this.editor?.getModel().pushStackElement()
    }

    /** Change the code, which Undo takes back, and go on typing at its end. */
    async editCode(editFor) {
      const editor = await this.ensureEditor()
      if (!editor) return
      const model = editor.getModel()
      editor.pushUndoStop()
      editor.executeEdits('quarto-pyodide', [editFor(model)])
      editor.pushUndoStop()
      const last = model.getLineCount()
      editor.setPosition({ lineNumber: last, column: model.getLineMaxColumn(last) })
      editor.revealLine(last)
      editor.focus()
    }

    /** The short note next to Copy: how the last run went. */
    setStatus(text) {
      qpyodide.fillStatus(this.status, { text })
    }

    /** What the line under the code says. */
    setActivity(text, detail = '', title = '') {
      this.activityText = text
      this.activityMessage.replaceChildren(text)
      if (detail) this.activityMessage.append(' ', element('small', { text: detail }))
      this.activityMessage.title = title
      this.showTime()
    }

    setPhase(phase) {
      this.phase = phase
      this.element.dataset.phase = phase
      this.stopButton.title = this.stopTitle
      this.onPhase?.(this)
    }

    get stopTitle() {
      if (this.phase === 'queued') return STOP_TITLE_QUEUED
      return this.engine.canInterrupt && !this.stopping ? STOP_TITLE_INTERRUPT : STOP_TITLE_RESTART
    }

    /** Reset is only there when there is something to go back to. */
    showReset(code) {
      this.resetButton.hidden = code.trimEnd() === this.originalCode.trimEnd()
    }

    /** Whole seconds of running so far, without installs or waiting for input. */
    get seconds() {
      const current = this.runningSince === null ? 0 : Date.now() - this.runningSince
      return Math.floor((this.ranMs + current) / 1000)
    }

    showTime() {
      const text = this.runningSince !== null && this.seconds >= 1 ? `${this.seconds} s` : ''
      if (this.activityTime.textContent === text) return
      this.activityTime.textContent = text
      this.onPhase?.(this)
    }

    pauseClock() {
      if (this.runningSince !== null) this.ranMs += Date.now() - this.runningSince
      this.runningSince = null
    }

    /** Say what comes before this cell: Python's start, or other cells. */
    showQueued() {
      if (this.startupNews) this.setActivity(this.startupNews, 'Runs when ready.')
      else this.setActivity('Queued', this.ahead > 1 ? `behind ${this.ahead} cells` : 'next in line')
    }

    /**
     * What Python's start is up to, or nothing once it is over. Until then, the
     * cell looks like it will take a while.
     */
    showStartup(news) {
      this.startupNews = news
      this.element.toggleAttribute('data-starting', Boolean(news))
      for (const button of [this.runButton, this.checkButton]) {
        if (!button) continue
        button.dataset.title ??= button.title
        button.title = news ? 'Runs when Python is ready' : button.dataset.title
      }
      if (this.phase === 'queued') this.showQueued()
    }

    showRunning() {
      this.runningSince = Date.now()
      this.setActivity('Running')
      this.setPhase('running')
    }

    onScreen() {
      const { top, bottom } = this.element.getBoundingClientRect()
      return bottom > 0 && top < window.innerHeight
    }

    stopTicker() {
      if (this.ticker !== null) clearInterval(this.ticker)
      this.ticker = null
    }

    /** Whether the cell shows what came out of other code than it has now. */
    get isEdited() {
      return ['done', 'error', 'stopped'].includes(this.phase) && this.ranCode !== this.code
    }

    /** Run the reader's code. If it is only a `part` of what the cell has, an exercise doesn't start over. */
    run(code = this.code, { front = false, onStart, onDone, startup = false, check = false, part = false, slider = false } = {}) {
      let showActivity = null
      const showBusy = () => {
        this.setRunnable(false)
        this.setStatus('')
      }
      if (!startup) qpyodide.status?.runStarted()
      return this.execute(code, {
        onPending: () => {
          this.ranCode = this.code
          // Quick runs would make the buttons blink while a slider moves.
          if (!slider) showBusy()
          this.setPhase('queued')
          showActivity = setTimeout(() => {
            showBusy()
            this.activity.hidden = false
          }, ACTIVITY_DELAY_MS)
        },
        onQueued: (ahead) => {
          this.ahead = ahead
          this.showQueued()
          this.setPhase('queued')
        },
        onStart: ({ again }) => {
          this.stopping = false
          this.setVerdict(null, { hold: check })
          this.showNumber(again ? this.number : ++this.engine.runCount)
          this.ranMs = 0
          this.showRunning()
          this.stopTicker()
          this.ticker = setInterval(() => this.showTime(), TICK_MS)
        },
        onPackages: (names, wanted = []) => {
          this.pauseClock()
          const { text, detail } = qpyodide.describePackages(names, wanted)
          this.setActivity(text, detail, names.join(', '))
          this.setPhase('installing')
          this.installing = text
        },
        onSlow: () => {
          if (this.phase !== 'installing') return
          this.setActivity(`${this.installing.replace('Installing', 'Still installing')}.`, 'The connection seems slow')
        },
        onLoaded: () => {
          this.showRunning()
        },
        onStopping: () => {
          this.stopping = true
          this.setActivity('Stopping,', 'or press Stop again to restart Python')
          this.stopButton.title = this.stopTitle
        },
        onVerdict: (verdict) => this.setVerdict(verdict),
        onInput: (prompt, reply) => {
          this.pauseClock()
          this.setActivity('Waiting for your answer')
          // Go to the box, unless the reader is busy elsewhere on the page or
          // did not start this run.
          const active = document.activeElement
          const focus = !startup && (!active || active.contains(this.element) || this.element.contains(active))
          const line = this.renderer.input(prompt, (text) => {
            this.showRunning()
            reply(text)
          }, { focus })
          this.setPhase('waiting')
          // The question can be below the fold, under a long cell. Slides stay
          // put: scrolling inside one shifts the whole deck.
          if (focus && this.onScreen() && !this.element.closest('.reveal')) line.scrollIntoView?.({ block: 'nearest' })
        },
        onDone: (result) => {
          this.stopTicker()
          this.pauseClock()
          clearTimeout(showActivity)
          const stopHadFocus = document.activeElement === this.stopButton
          this.activity.hidden = true
          this.setRunnable(true)
          if (stopHadFocus) this.runButton.focus({ preventScroll: true })
          if (!this.verdict) this.setVerdict(null)
          this.showResult(result)
          onDone?.(result)
          if (this.slidOn && !result.stopped) Promise.resolve().then(() => this.slide())
          this.slidOn = false
        },
      }, { front, onStart, check, part, slider })
    }

    /** Run after a slider moved. While a run goes on, only the last move waits for its turn. */
    slide() {
      if (this.pending) this.slidOn = true
      else this.run(this.code, { slider: true })
    }

    setVerdict(verdict, ...rest) {
      this.verdict = verdict
      this.showVerdict?.(verdict, ...rest)
    }

    showResult(result) {
      const { stopped, error, restarted, installMs = 0 } = result
      const skipped = stopped && this.phase === 'queued' && !error && !restarted
      const outcome = skipped ? { phase: 'skipped', text: 'Not run' } : qpyodide.describeResult(result)
      const title = installMs && !stopped ? `Installing packages took another ${qpyodide.formatDuration(installMs)}` : ''
      qpyodide.fillStatus(this.status, { ...outcome, title })
      this.setPhase(outcome.phase)
    }

    stop() {
      this.pending?.handle?.stop()
    }

    reset() {
      this.initialCode = this.originalCode
      this.editorPlaceholder.textContent = this.originalCode
      this.editor?.setValue(this.originalCode)
      this.followCode(this.originalCode)
      if (this.status.textContent === RESTORED_STATUS) this.setStatus('')
    }

    copy() {
      const clipboard = navigator.clipboard
      if (!clipboard) return
      clipboard.writeText(this.code || '').then(() => {
        this.copyButton.replaceChildren(qpyodide.icon('check'))
        clearTimeout(this.copyTimer)
        this.copyTimer = setTimeout(() => {
          this.copyButton.replaceChildren(qpyodide.icon('copy'))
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

  // The part of the page with the cell that the reader clicked or typed in last.
  let lastUsed = null
  for (const event of ['focusin', 'pointerdown']) {
    document.addEventListener(event, ({ target }) => { lastUsed = target.closest?.('.qpyodide-interactive-area') ?? lastUsed })
  }

  /**
   * The cell that code for variables in `envir` goes to from the window: the one
   * used last, or the closest one to the middle of the screen.
   */
  qpyodide.cellFor = function cellFor(envir = 'global') {
    const cells = qpyodide.page.cells.filter(({ options, takesCode }) => {
      if (!takesCode) return false
      const own = options.envir || 'global'
      return own === envir || (envir === 'global' && options.inherit !== 'false')
    })
    const away = ({ element }) => {
      const { top, bottom } = element.getBoundingClientRect()
      // Those on other slides have no place.
      return element.offsetWidth ? Math.abs((top + bottom - innerHeight) / 2) : Infinity
    }
    return cells.find(({ element }) => element === lastUsed) ?? cells.sort((one, other) => away(one) - away(other))[0]
  }

  /** `showLanguageLogo` is the document option: `auto`, `true` or `false`. */
  qpyodide.createCell = function createCell(cellData, engine, { showLanguageLogo = 'auto' } = {}) {
    switch (cellData.options.context) {
      case 'setup':
        return new SetupCell(cellData, engine)
      case 'output':
        return new OutputCell(cellData, engine)
      default:
        return new InteractiveCell({ ...cellData, showLanguageLogo }, engine)
    }
  }
})()
