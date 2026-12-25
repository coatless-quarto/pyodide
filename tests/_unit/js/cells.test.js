import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

class FakeEngine {
  constructor() {
    this.calls = []
    this.state = 'ready'
    this.canInterrupt = false
    this.runCount = 0
    this.restarting = []
  }

  on(event, handler) {
    if (event === 'restarting') this.restarting.push(handler)
    return this
  }

  restart() {
    this.runCount = 0
    for (const handler of this.restarting) handler()
  }

  run(code, options, handlers = {}, extra = {}) {
    const call = { code, options, handlers, extra, stops: 0 }
    call.done = new Promise((resolve) => {
      call.resolve = resolve
    })
    this.calls.push(call)
    return { id: this.calls.length, stop: () => { call.stops += 1 }, done: call.done }
  }
}

const OK = { ok: true, error: null, stopped: false, restarted: false, elapsedMs: 2000 }

function finish(call, result = OK) {
  call.handlers.onDone?.(result)
  call.resolve(result)
}

const OPTIONS = {
  context: 'interactive',
  autorun: 'false',
  label: 'unnamed-chunk-1',
  classes: '',
  results: 'markup',
  output: 'true',
  warning: 'true',
  message: 'true',
  comment: '',
  'fig-width': '',
  'fig-height': '',
  dpi: '',
  'fig-cap': '',
  'out-width': '',
  'out-height': '',
  'read-only': 'false',
}

/** An editor with as much of Monaco as adding a line takes */
const editorOf = (code) => {
  const editor = {
    value: code, steps: [], focused: false,
    getValue: () => editor.value,
    getModel: () => ({
      getLineCount: () => editor.value.split('\n').length,
      getLineContent: (line) => editor.value.split('\n')[line - 1],
      getLineMaxColumn: (line) => editor.value.split('\n')[line - 1].length + 1,
      getFullModelRange() { return { startLineNumber: 1, startColumn: 1, endLineNumber: this.getLineCount(), endColumn: this.getLineMaxColumn(this.getLineCount()) } },
    }),
    pushUndoStop: () => editor.steps.push('undo'),
    executeEdits: (_, [{ range, text }]) => {
      // All of it, or a place at the end
      editor.value = range.startLineNumber === 1 && range.startColumn === 1 ? text : editor.value + text
      editor.steps.push('edit')
    },
    setPosition: (position) => { editor.position = position },
    revealLine() {},
    focus: () => { editor.focused = true },
  }
  return editor
}

describe('cells', () => {
  let ctx
  let q
  let engine
  let observers
  let editors
  let clipboard

  const load = (globals = {}) => {
    observers = []
    editors = []
    clipboard = []
    ctx = loadBrowserScripts(['qpyodide-output.js', 'qpyodide-plots.js', 'qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-variables.js', 'qpyodide-exercises.js', 'qpyodide-cells.js'], {
      globals: {
        // Resolve the host's timers at call time so vi.useFakeTimers() applies.
        setInterval: (...args) => setInterval(...args),
        clearInterval: (...args) => clearInterval(...args),
        setTimeout: (...args) => setTimeout(...args),
        clearTimeout: (...args) => clearTimeout(...args),
        IntersectionObserver: class {
          constructor(callback, options) {
            this.callback = callback
            this.options = options
            this.targets = []
            observers.push(this)
          }
          observe(target) { this.targets.push(target) }
          unobserve(target) { this.targets = this.targets.filter((t) => t !== target) }
          disconnect() { this.targets = [] }
        },
        ...globals,
      },
    })
    Object.defineProperty(ctx.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { clipboard.push(text) } },
    })
    q = ctx.qpyodide
    q.createEditor = async (container, { code, onRunAll, onChange }) => {
      const editor = {
        value: code,
        onRunAll,
        onChange,
        getValue() { return this.value },
        setValue(value) { this.value = value },
      }
      editors.push([container, editor])
      return editor
    }
    engine = new FakeEngine()
  }

  const interactive = (options = {}, code = '1 + 1') =>
    q.createCell({ id: 3, code, options: { ...OPTIONS, ...options } }, engine)

  const intersect = async (cell) => {
    for (const observer of observers) {
      observer.callback(observer.targets.filter((t) => cell.element.contains(t) || t === cell.element)
        .map((target) => ({ target, isIntersecting: true })), observer)
    }
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const $ = (cell, selector) => cell.element.querySelector(selector)

  beforeEach(() => load())
  afterEach(() => vi.useRealTimers())

  it('builds the interactive DOM with ids, data-id and classes', () => {
    const cell = interactive({ classes: 'my-cell other', label: 'demo' })
    const element = cell.element
    expect(element.id).toBe('qpyodide-interactive-area-3')
    expect([...element.classList]).toEqual(['qpyodide-interactive-area', 'my-cell', 'other'])
    expect(element.dataset.id).toBe('demo')

    const run = $(cell, '.qpyodide-editor-toolbar #qpyodide-button-run-3')
    expect(run.classList.contains('qpyodide-button-run')).toBe(true)
    expect(run.textContent.trim()).toBe('Run')
    expect(run.title).toBe('Run code (Shift + Enter)')
    expect(run.disabled).toBe(false)

    const stop = $(cell, '#qpyodide-button-stop-3')
    expect(stop.classList.contains('qpyodide-button-stop')).toBe(true)
    expect(stop.getAttribute('aria-label')).toBe('Stop')
    expect(stop.title).toBe('Stop (restarts Python and clears variables)')
    // Stop is on the line under the code that shows while the cell is busy.
    expect(stop.closest('#qpyodide-activity-3').hidden).toBe(true)
    expect($(cell, '.qpyodide-editor + #qpyodide-activity-3 + #qpyodide-output-3')).not.toBe(null)
    expect($(cell, '#qpyodide-button-run-3 + .qpyodide-run-number + #qpyodide-cell-status-3'), 'what happened last, in one place').not.toBe(null)

    const status = $(cell, '#qpyodide-cell-status-3')
    expect(status.classList.contains('qpyodide-cell-status')).toBe(true)
    expect(status.getAttribute('aria-live')).toBe('polite')

    expect($(cell, '#qpyodide-button-reset-3').getAttribute('aria-label')).toBe('Reset code')
    expect($(cell, '#qpyodide-button-copy-3').getAttribute('aria-label')).toBe('Copy code')

    const editor = $(cell, '#qpyodide-editor-3')
    expect(editor.classList.contains('qpyodide-editor')).toBe(true)
    expect(editor.querySelector('pre.qpyodide-editor-placeholder').textContent).toBe('1 + 1')

    const output = $(cell, '#qpyodide-output-3')
    expect(output.classList.contains('qpyodide-output')).toBe(true)
    expect(output.getAttribute('aria-live')).toBe('polite')
  })

  it('the stop tooltip is plain Stop when Python can be interrupted', () => {
    engine.canInterrupt = true
    expect($(interactive(), '#qpyodide-button-stop-3').title).toBe('Stop')
  })

  it('says when packages take longer than usual', () => {
    const cell = interactive()
    cell.run()
    const { handlers } = engine.calls[0]
    const says = () => $(cell, '.qpyodide-activity-message').textContent
    handlers.onStart()
    handlers.onPackages(['pandas', 'numpy'], ['pandas'])
    expect(says()).toBe('Installing pandas and 1 package it needs')
    handlers.onSlow()
    handlers.onSlow()
    expect(says()).toBe('Still installing pandas. The connection seems slow')
    handlers.onLoaded()
    expect(says()).toBe('Running')
  })

  it('says that it is stopping, and what a second Stop does', () => {
    engine.canInterrupt = true
    const cell = interactive()
    cell.run()
    const { handlers } = engine.calls[0]
    handlers.onStart()
    handlers.onStopping()
    expect($(cell, '.qpyodide-activity-message').textContent).toBe('Stopping, or press Stop again to restart Python')
    expect($(cell, '#qpyodide-button-stop-3').title).toBe('Stop (restarts Python and clears variables)')
    expect(cell.phase).toBe('running')
    handlers.onStart()
    expect($(cell, '#qpyodide-button-stop-3').title, 'the next run starts over').toBe('Stop')
  })

  it('run while pending returns null and does not call engine.run twice', () => {
    const cell = interactive()
    expect(cell.run()).not.toBe(null)
    expect(cell.run()).toBe(null)
    $(cell, '#qpyodide-button-run-3').click()
    expect(engine.calls).toHaveLength(1)
    finish(engine.calls[0])
    expect(cell.run()).not.toBe(null)
    expect(engine.calls).toHaveLength(2)
  })

  it('a run that finishes synchronously does not leave the cell pending', () => {
    engine.run = (code, options, handlers) => {
      const result = { ok: false, error: { name: 'StartupError', message: 'boom', traceback: '', interrupted: false }, stopped: false, restarted: false, elapsedMs: 0 }
      handlers.onDone(result)
      return { id: 1, stop() {}, done: Promise.resolve(result) }
    }
    const cell = interactive()
    cell.run()
    expect($(cell, '#qpyodide-button-run-3').disabled).toBe(false)
    expect($(cell, '.qpyodide-output-error').textContent).toBe("Python couldn't start: boom")
    expect(cell.run()).not.toBe(null)
  })

  it('Run is disabled and Stop visible while pending; Stop calls handle.stop', () => {
    vi.useFakeTimers()
    const cell = interactive()
    const run = $(cell, '#qpyodide-button-run-3')
    const stop = $(cell, '#qpyodide-button-stop-3')
    run.click()
    expect(run.disabled).toBe(true)
    // A quick cell finishes before the line shows, so it doesn't flicker.
    expect($(cell, '#qpyodide-activity-3').hidden).toBe(true)
    vi.advanceTimersByTime(500)
    expect($(cell, '#qpyodide-activity-3').hidden).toBe(false)
    engine.calls[0].handlers.onStart()
    stop.click()
    expect(engine.calls[0].stops).toBe(1)
    finish(engine.calls[0], { ok: false, error: null, stopped: true, restarted: false, elapsedMs: 0 })
    expect(run.disabled).toBe(false)
    expect($(cell, '#qpyodide-activity-3').hidden).toBe(true)
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Stopped')
  })

  it('stopping the focused Stop button hands focus to Run', () => {
    const cell = interactive()
    ctx.document.body.append(cell.element)
    cell.run()
    $(cell, '#qpyodide-activity-3').hidden = false
    $(cell, '#qpyodide-button-stop-3').focus()
    finish(engine.calls[0])
    expect(ctx.document.activeElement).toBe($(cell, '#qpyodide-button-run-3'))
  })

  it('a queued cell keeps its old output until it starts, and says Not run if withdrawn', () => {
    const cell = interactive()
    cell.run()
    engine.calls[0].handlers.onStart()
    engine.calls[0].handlers.onStream('stdout', 'old\n')
    finish(engine.calls[0])
    cell.run()
    engine.calls[1].handlers.onQueued(1)
    expect($(cell, '#qpyodide-output-3').textContent).toBe('old\n')
    expect(cell.phase).toBe('queued')
    finish(engine.calls[1], { ...OK, ok: false, stopped: true, elapsedMs: 0 })
    expect($(cell, '#qpyodide-output-3').textContent).toBe('old\n')
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Not run')
    expect(cell.phase).toBe('skipped')
    cell.run()
    engine.calls[2].handlers.onStart()
    expect($(cell, '#qpyodide-output-3').textContent).toBe('')
  })

  it('reports each change of phase, on the element too', () => {
    const cell = interactive()
    const phases = []
    cell.onPhase = (changed) => phases.push(changed.phase)
    cell.run()
    const { handlers } = engine.calls[0]
    handlers.onQueued(1)
    handlers.onStart()
    handlers.onPackages(['numpy'], ['numpy'])
    handlers.onLoaded()
    handlers.onInput('', () => {})
    finish(engine.calls[0])
    expect(phases.filter((phase, i) => phase !== phases[i - 1])).toEqual(['queued', 'running', 'installing', 'running', 'waiting', 'done'])
    expect(cell.element.dataset.phase).toBe('done')
  })

  it('tells the caller about the result before the next run can start', () => {
    const cell = interactive()
    const results = []
    cell.run('x', { onDone: (result) => results.push([result, cell.phase]) })
    engine.calls[0].handlers.onDone(OK)
    expect(results).toEqual([[OK, 'done']])
  })

  it('passes run options parsed from the cell options', () => {
    const cell = interactive({ label: 'fig', warning: 'false', 'fig-width': '4', 'fig-height': '3', dpi: '' })
    cell.run()
    expect(engine.calls[0].options).toEqual({ label: 'fig', warning: false, figWidth: 4, figHeight: 3, dpi: null, envir: null, exercise: false, inherit: true, solution: null, checks: null, mistakes: null, setup: null, part: false, input: true })
    expect(engine.calls[0].code).toBe('1 + 1')
  })

  it('keeps the variables of other cells away from one that starts clean', () => {
    const cell = interactive({ envir: 'ex01', inherit: 'false' })
    cell.run()
    expect(engine.calls[0].options.inherit).toBe(false)
    expect(cell.variables.inherit).toBe(false)
  })

  it('sends what prepares an exercise along with every run', () => {
    const setup = [{ label: 'ex01-setup', code: 'x = 1' }]
    const cell = q.createCell({ id: 3, code: 'x', options: { ...OPTIONS, exercise: 'true', envir: 'ex01' }, setup }, engine)
    cell.run()
    expect(engine.calls[0].options.setup).toEqual([['ex01-setup', 'x = 1']])
    expect([cell, interactive()].map(({ variables }) => variables?.prepared), 'what its empty list says').toEqual([true, undefined])
  })

  it('says so when only a line or a selection runs', async () => {
    let hooks
    ctx.qpyodide.createEditor = async (container, given) => { hooks = given; return { layout() {}, onDidChangeModelContent() {}, getValue: () => 'x' } }
    const cell = interactive()
    await cell.ensureEditor()
    hooks.onRunSelection('x = 1')
    finish(engine.calls[0])
    hooks.onRunAll('x')
    expect(engine.calls.map(({ code, options }) => [code, options.part])).toEqual([['x = 1', true], ['x', false]])
  })

  it('sends what checks an answer along only for a check', () => {
    const cell = q.createCell({ id: 3, code: '1', options: { ...OPTIONS, exercise: 'true' }, solution: '2', checks: 'result == 2', mistakes: [{ code: '1', message: 'No' }] }, engine)
    const verdicts = []
    cell.showVerdict = (...args) => verdicts.push(args)
    cell.checkButton = ctx.document.createElement('button')
    cell.run()
    expect(engine.calls[0].options).toMatchObject({ exercise: true, solution: null, checks: null, mistakes: null })
    expect(cell.checkButton.disabled).toBe(true)
    finish(engine.calls[0])
    expect(cell.checkButton.disabled).toBe(false)
    verdicts.length = 0
    cell.run(undefined, { check: true })
    expect(engine.calls[1].options).toMatchObject({ solution: '2', checks: 'result == 2', mistakes: ['1'] })
    engine.calls[1].handlers.onStart()
    engine.calls[1].handlers.onVerdict({ correct: true, message: '' })
    expect(verdicts.splice(0), 'the last one goes as a run starts, but keeps its place').toEqual([[null, { hold: true }], [{ correct: true, message: '' }]])
    expect(cell.verdict).toEqual({ correct: true, message: '' })
    finish(engine.calls[1])
    expect(verdicts).toEqual([])
    cell.run(undefined, { check: true })
    engine.calls[2].handlers.onStart()
    expect(cell.verdict).toBe(null)
    finish(engine.calls[2])
    expect(verdicts, 'and its place too if there is no other').toEqual([[null, { hold: true }], [null]])
  })

  const activity = (cell) => $(cell, '.qpyodide-activity-message').textContent.trim()
  const clock = (cell) => $(cell, '.qpyodide-activity-time').textContent
  const status = (cell) => $(cell, '#qpyodide-cell-status-3').textContent

  it('walks through waiting for Python, running with a clock, and done', () => {
    vi.useFakeTimers()
    const cell = interactive()
    cell.showStartup('Loading Python…')
    expect(cell.phase, 'news alone starts nothing').toBe('idle')
    // It looks like it takes a while, but can be pressed.
    expect([cell.runButton.disabled, cell.runButton.title, cell.element.hasAttribute('data-starting')]).toEqual([false, 'Runs when Python is ready', true])
    cell.run()
    const call = engine.calls[0]
    call.handlers.onQueued(1)
    expect(activity(cell)).toBe('Loading Python… Runs when ready.')
    cell.showStartup('Installing numpy')
    expect(activity(cell)).toBe('Installing numpy Runs when ready.')
    cell.showStartup('')
    expect(activity(cell)).toBe('Queued next in line')
    expect([cell.runButton.title, cell.element.hasAttribute('data-starting')]).toEqual(['Run code (Shift + Enter)', false])
    call.handlers.onStart()
    expect(activity(cell)).toBe('Running')
    vi.advanceTimersByTime(990)
    expect(clock(cell)).toBe('')
    vi.advanceTimersByTime(510)
    expect(clock(cell)).toBe('1 s')
    vi.advanceTimersByTime(1000)
    expect(clock(cell)).toBe('2 s')
    finish(call, { ...OK, elapsedMs: 2000 })
    expect(status(cell)).toBe('Done in 2.0 s')
    vi.advanceTimersByTime(5000)
    expect(status(cell)).toBe('Done in 2.0 s')
  })

  it('Stop says what it would do: a queued cell only leaves the queue', () => {
    const cell = interactive()
    const stop = $(cell, '#qpyodide-button-stop-3')
    cell.run()
    engine.calls[0].handlers.onQueued(1)
    expect(stop.title).toBe('Take this cell out of the queue')
    engine.calls[0].handlers.onStart()
    expect(stop.title).toBe('Stop (restarts Python and clears variables)')
  })

  it('shows the code at the size the editor will have', () => {
    const size = (scale) => interactive({ 'editor-font-scale': scale }).element.querySelector('.qpyodide-editor-placeholder').style.fontSize
    expect([size('0.5'), size('1'), size('')]).toEqual(['0.5em', '1em', '1em'])
  })

  it('says how many cells a queued one is behind', () => {
    const cell = interactive()
    cell.run()
    engine.calls[0].handlers.onQueued(3)
    expect(activity(cell)).toBe('Queued behind 3 cells')
    engine.calls[0].handlers.onQueued(1)
    expect(activity(cell)).toBe('Queued next in line')
  })

  it('describes packages by what the cell imports, then counts the rest', () => {
    const describePackages = (...args) => ({ ...q.describePackages(...args) })
    expect(describePackages(['numpy'], ['numpy'])).toEqual({ text: 'Installing numpy', detail: '' })
    expect(describePackages(['cycler', 'matplotlib', 'numpy'], ['matplotlib'])).toEqual({ text: 'Installing matplotlib', detail: 'and 2 packages it needs' })
    expect(describePackages(['a', 'b', 'c'], ['a', 'b'])).toEqual({ text: 'Installing a and b', detail: 'and 1 package they need' })
    expect(describePackages(['a', 'b', 'c', 'd', 'e'], ['a', 'b', 'c', 'd', 'e'])).toEqual({ text: 'Installing a, b, c and 2 more', detail: '' })
    // Pyodide couldn't tell which ones the cell asked for.
    expect(describePackages(['a', 'b'], [])).toEqual({ text: 'Installing a and b', detail: '' })
  })

  it('stops the clock while packages install, and mentions the install afterwards', () => {
    vi.useFakeTimers()
    const cell = interactive()
    cell.run()
    const call = engine.calls[0]
    call.handlers.onStart()
    call.handlers.onPackages(['numpy', 'pandas'], ['pandas'])
    vi.advanceTimersByTime(3000)
    expect(activity(cell)).toBe('Installing pandas and 1 package it needs')
    expect($(cell, '.qpyodide-activity-message').title).toBe('numpy, pandas')
    expect(clock(cell)).toBe('')
    call.handlers.onLoaded()
    expect(activity(cell)).toBe('Running')
    expect(clock(cell)).toBe('')
    vi.advanceTimersByTime(1250)
    expect(clock(cell)).toBe('1 s')
    finish(call, { ...OK, elapsedMs: 1500, installMs: 3000 })
    expect(status(cell)).toBe('Done in 1.5 s')
    expect($(cell, '#qpyodide-cell-status-3').title).toBe('Installing packages took another 3.0 s')
  })

  it('writes durations people can read', () => {
    expect([4, 99.6, 1234, 59940, 61000, 3600000].map((ms) => q.formatDuration(ms)))
      .toEqual(['4 ms', '0.1 s', '1.2 s', '59.9 s', '1 min 1 s', '60 min 0 s'])
  })

  it('logs the run to history when it starts', () => {
    const cell = interactive({ label: 'demo' })
    cell.run()
    expect(q.history.entries).toHaveLength(0)
    engine.calls[0].handlers.onStart()
    expect(q.history.entries).toHaveLength(1)
    expect(q.history.entries[0]).toMatchObject({ label: 'demo', code: '1 + 1', number: 1, context: 'interactive', target: 'qpyodide-interactive-area-3', result: null })
    finish(engine.calls[0], OK)
    expect(q.history.entries[0].result).toMatchObject({ elapsedMs: OK.elapsedMs })
  })

  it('keeps its code out of the history if the author wants that', () => {
    const cell = interactive({ label: 'demo', history: 'false' })
    cell.run()
    engine.calls[0].handlers.onStart()
    expect(q.history.entries[0]).toMatchObject({ label: 'demo', code: '', hidden: true, number: 1 })
  })

  it('renders stream and display output and an error', async () => {
    const cell = interactive()
    cell.run()
    const { handlers } = engine.calls[0]
    handlers.onStart()
    handlers.onStream('stdout', 'hi\n')
    await handlers.onDisplay({ 'text/plain': '2' }, {})
    finish(engine.calls[0], { ok: false, error: { name: 'ValueError', message: 'x', traceback: 'Traceback\nValueError: x', interrupted: false }, stopped: false, restarted: false, elapsedMs: 10 })
    const output = $(cell, '#qpyodide-output-3')
    expect([...output.children].map((e) => e.className)).toEqual([
      'qpyodide-output-stdout', 'qpyodide-output-text', 'qpyodide-output-error',
    ])
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Error')
  })

  it('puts several plots into one place, in cells with an editor', async () => {
    const plots = async (cell, count) => {
      if (cell.run) cell.run()
      else cell.runStartup()
      const { handlers } = engine.calls.at(-1)
      handlers.onStart()
      const blocks = []
      for (let i = 0; i < count; i++) {
        await handlers.onDisplay({ 'image/png': 'AAAA' }, {})
        blocks.push(cell.output.children.length)
      }
      finish(engine.calls.at(-1))
      return [...blocks, cell.output.children.length]
    }
    expect(await plots(interactive(), 2), 'the second one waits for a third').toEqual([1, 1, 2])
    expect(await plots(interactive(), 3)).toEqual([1, 1, 1, 1])
    expect(await plots(q.createCell({ id: 9, code: 'x', options: { ...OPTIONS, context: 'output' } }, engine), 3)).toEqual([1, 2, 3, 3])
  })

  it('clears the previous output when a new run starts', () => {
    const cell = interactive()
    cell.run()
    engine.calls[0].handlers.onStream('stdout', 'old')
    finish(engine.calls[0])
    cell.run()
    engine.calls[1].handlers.onStart()
    expect($(cell, '#qpyodide-output-3').textContent).toBe('')
  })

  it('the Run button runs the original code before the editor exists', () => {
    const cell = interactive({}, 'print("hi")')
    expect(editors).toHaveLength(0)
    $(cell, '#qpyodide-button-run-3').click()
    expect(engine.calls[0].code).toBe('print("hi")')
  })

  it('creates editors only for cells near the viewport', async () => {
    const near = interactive()
    const far = q.createCell({ id: 4, code: 'far', options: { ...OPTIONS } }, engine)
    expect(observers.length).toBeGreaterThan(0)
    expect(observers[0].options.rootMargin).toBe('200px')
    expect(editors).toHaveLength(0)
    await intersect(near)
    expect(editors).toHaveLength(1)
    expect(editors[0][0]).toBe($(near, '#qpyodide-editor-3'))
    await intersect(near)
    expect(editors).toHaveLength(1)
    expect(far.element.querySelector('pre.qpyodide-editor-placeholder')).not.toBe(null)
  })

  it('creates the editor without waiting for a scroll if there is no IntersectionObserver', async () => {
    load({ IntersectionObserver: undefined })
    interactive()
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(editors).toHaveLength(1)
  })

  it('builds editors one at a time, each when the browser is idle', async () => {
    const idle = []
    load({ requestIdleCallback: (callback) => idle.push(callback) })
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0))
    const loads = []
    q.loadMonaco = async () => { loads.push(editors.length) }
    const cells = [1, 2].map((id) => q.createCell({ id, code: `${id}`, options: { ...OPTIONS } }, engine))
    for (const cell of cells) await intersect(cell)
    expect([loads.length, editors.length, idle.length]).toEqual([0, 0, 1])
    idle.shift()()
    await turn()
    // Starting Monaco and building an editor are separate steps.
    expect([loads.length, editors.length, idle.length]).toEqual([1, 0, 1])
    idle.shift()()
    await turn()
    expect([editors.length, idle.length]).toEqual([1, 1])
    idle.shift()()
    await turn()
    expect([editors.length, idle.length]).toEqual([2, 0])
  })

  it('builds the editor at once when the reader presses on the code, and hands it the focus', async () => {
    load({ requestIdleCallback: () => {} })
    const cell = interactive()
    let focused = 0
    const create = q.createEditor
    q.createEditor = async (...args) => Object.assign(await create(...args), { focus() { focused += 1 } })
    $(cell, '.qpyodide-editor-placeholder').click()
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(editors).toHaveLength(1)
    expect(focused).toBe(1)
  })

  it('once the editor exists, runs its code and drops the placeholder', async () => {
    const cell = interactive()
    await intersect(cell)
    expect($(cell, 'pre.qpyodide-editor-placeholder')).toBe(null)
    editors[0][1].setValue('2 + 2')
    expect(cell.code).toBe('2 + 2')
    $(cell, '#qpyodide-button-run-3').click()
    expect(engine.calls[0].code).toBe('2 + 2')
    finish(engine.calls[0])
    editors[0][1].onRunAll('3 + 3')
    expect(engine.calls[1].code).toBe('3 + 3')
  })

  it('reset shows once the code has changed, and restores the original', async () => {
    const cell = interactive()
    const reset = $(cell, '#qpyodide-button-reset-3')
    expect(reset.hidden).toBe(true)
    await intersect(cell)
    editors[0][1].setValue('changed')
    editors[0][1].onChange('changed')
    expect(reset.hidden).toBe(false)
    reset.click()
    expect(cell.code).toBe('1 + 1')
    expect(reset.hidden).toBe(true)
  })

  it('a restarted result shows the restart notice', () => {
    const cell = interactive()
    cell.run()
    finish(engine.calls[0], { ok: false, error: null, stopped: true, restarted: true, elapsedMs: 0 })
    expect($(cell, '.qpyodide-output-notice').textContent).toBe(q.RESTART_NOTICE)
    expect(q.RESTART_NOTICE).toBe('Stopped. Python was restarted, so variables from earlier cells were cleared. Setup cells were run again.')
  })

  it('an interrupted result shows Execution interrupted.', () => {
    const cell = interactive()
    cell.run()
    finish(engine.calls[0], { ok: false, error: { name: 'KeyboardInterrupt', message: 'Execution interrupted.', traceback: '', interrupted: true }, stopped: true, restarted: false, elapsedMs: 0 })
    expect($(cell, '.qpyodide-output-error').textContent).toBe('Execution interrupted.')
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Stopped')
  })

  it('an interactive cell with autorun runs at startup, at the front when asked', () => {
    const cell = interactive({ autorun: 'true' })
    const handle = cell.runStartup({ front: true })
    expect(handle).not.toBe(null)
    expect(engine.calls[0].extra).toEqual({ front: true })
    expect(interactive().runStartup()).toBe(null)
  })

  it('an output cell replaces its placeholder with output when done', async () => {
    const cell = q.createCell({ id: 5, code: 'print("x")', options: { ...OPTIONS, context: 'output', autorun: 'true' } }, engine)
    expect(cell.element.id).toBe('qpyodide-output-area-5')
    const placeholder = cell.element.querySelector('.qpyodide-placeholder')
    expect(placeholder.querySelector('[data-icon=python]')).not.toBe(null)
    expect(placeholder.querySelector('.qpyodide-icon-spinner')).not.toBe(null)
    expect(placeholder.textContent).toContain('Loading Python…')
    expect(cell.element.querySelector('#qpyodide-output-5.qpyodide-output')).not.toBe(null)
    expect(cell.element.querySelector('.qpyodide-editor')).toBe(null)

    cell.runStartup()
    const { handlers } = engine.calls[0]
    handlers.onStart()
    handlers.onStream('stdout', 'x\n')
    finish(engine.calls[0])
    expect(cell.element.querySelector('.qpyodide-placeholder')).toBe(null)
    expect(cell.element.querySelector('#qpyodide-output-5').textContent).toBe('x\n')
    expect(q.history.entries).toHaveLength(1)
  })

  it('a setup cell hides after success and shows the error after failure', () => {
    const cell = q.createCell({ id: 6, code: 'import x', options: { ...OPTIONS, context: 'setup', autorun: 'true' } }, engine)
    expect(cell.element.id).toBe('qpyodide-setup-area-6')
    expect(cell.element.querySelector('.qpyodide-placeholder')).not.toBe(null)

    cell.runStartup()
    engine.calls[0].handlers.onStream('stdout', 'setup output is not shown')
    finish(engine.calls[0])
    expect(cell.element.hidden).toBe(true)

    cell.runStartup({ front: true })
    expect(engine.calls[1].extra).toEqual({ front: true })
    finish(engine.calls[1], { ok: false, error: { name: 'ModuleNotFoundError', message: "No module named 'x'", traceback: "Traceback\nModuleNotFoundError: No module named 'x'", interrupted: false }, stopped: false, restarted: false, elapsedMs: 1 })
    expect(cell.element.hidden).toBe(false)
    expect(cell.element.querySelector('.qpyodide-placeholder')).toBe(null)
    expect(cell.element.querySelector('.qpyodide-output-error').textContent).toContain("No module named 'x'")
    expect(cell.element.textContent).not.toContain('setup output is not shown')
  })

  it('runStartup calls an onStart hook when each kind of cell starts', () => {
    const started = []
    const cells = [
      interactive({ autorun: 'true' }),
      q.createCell({ id: 7, code: 'a', options: { ...OPTIONS, context: 'output' } }, engine),
      q.createCell({ id: 8, code: 'b', options: { ...OPTIONS, context: 'setup' } }, engine),
    ]
    cells.forEach((c, i) => c.runStartup({ onStart: () => started.push(i) }))
    engine.calls.forEach((call) => call.handlers.onStart())
    expect(started).toEqual([0, 1, 2])
  })

  it('looks for help only when the cell is an exercise', () => {
    const helped = []
    q.addHelp = (cell) => helped.push([cell.label, Boolean(cell.element && cell.editorArea)])
    interactive({ label: 'plain', exercise: 'false' })
    interactive({ label: 'ex01', exercise: 'true' })
    expect(helped).toEqual([['ex01', true]])
  })

  it('runOptionsFor parses numbers and turns blanks into null', () => {
    expect(q.runOptionsFor({ label: 'a', warning: 'true', 'fig-width': '6.5', 'fig-height': '', dpi: '144', envir: 'exercise-1' }))
      .toEqual({ label: 'a', warning: true, figWidth: 6.5, figHeight: null, dpi: 144, envir: 'exercise-1', exercise: false, inherit: true })
    expect(q.runOptionsFor({ label: 'b', warning: 'false', 'fig-width': 'wide', 'fig-height': undefined, dpi: '' }))
      .toEqual({ label: 'b', warning: false, figWidth: null, figHeight: null, dpi: null, envir: null, exercise: false, inherit: true })
  })

  it('has a button for its variables, if it does not share them with all', () => {
    const cell = interactive({ envir: 'exercise-1' })
    const tag = $(cell, '.qpyodide-button-envir')
    expect(tag.textContent, 'only a picture, so that the buttons fit on one line').toBe('')
    expect(tag.getAttribute('aria-label')).toBe('Environment exercise-1')
    expect(tag.title).toContain('exercise-1')
    engine.requestVariables = () => {}
    tag.click()
    const list = $(cell, '.qpyodide-cell-variables')
    expect(list.getAttribute('aria-label')).toBe('Variables in exercise-1')
    expect(list.nextElementSibling, 'between the buttons and the code').toBe(cell.editorArea)
    tag.click()
    tag.click()
    expect(cell.element.querySelectorAll('.qpyodide-cell-variables')).toHaveLength(1)
    expect(list.hidden).toBe(false)
    for (const envir of ['', 'global']) expect($(interactive({ envir }), '.qpyodide-button-envir')).toBe(null)
  })

  it('takes the code for a variable at its end', async () => {
    const cell = interactive({ envir: 'exercise-1' }, 'x = 1')
    let editor
    q.createEditor = async (_, { code }) => (editor = editorOf(code))
    await cell.variables.adder().add('df["n"]')
    expect(editor.value).toBe('x = 1\ndf["n"]')
    expect(editor.steps, 'one step to undo').toEqual(['undo', 'edit', 'undo'])
    expect([editor.position, editor.focused]).toEqual([{ lineNumber: 2, column: 8 }, true])
    editor.value += '\n'
    await cell.addCode('df')
    expect(editor.value, 'without an empty line').toBe('x = 1\ndf["n"]\ndf')
    expect(interactive({ envir: 'exercise-1', 'read-only': 'true' }).variables.adder).toBe(undefined)
  })

  it('takes other code in place of its own, wherever it is', async () => {
    const cell = interactive({}, 'x = 1\nx')
    let editor
    q.createEditor = async (_, { code }) => (editor = editorOf(code))
    const calls = []
    cell.editorArea.scrollIntoView = (options) => calls.push(options)
    await cell.replaceCode('y = 2\ny + 1')
    expect([editor.value, editor.steps, editor.focused]).toEqual(['y = 2\ny + 1', ['undo', 'edit', 'undo'], true])
    expect(calls).toEqual([{ block: 'center' }])
    // Slides don't scroll.
    ctx.document.body.innerHTML = '<div class="reveal"><div class="slides"><section></section></div></div>'
    const slide = ctx.document.querySelector('section')
    slide.append(cell.element)
    ctx.Reveal = { getIndices: (each) => ({ h: each === slide ? 3 : 0, v: 1 }), slide: (...at) => calls.push(at) }
    await cell.replaceCode('z')
    expect(calls.slice(1)).toEqual([[3, 1]])
    expect(interactive({ 'read-only': 'true' }).takesCode).toBe(false)
  })

  it('finds the cell for code from the window', () => {
    const make = (label, options = {}) => q.createCell({ id: label, code: '', options: { ...OPTIONS, label, ...options } }, engine)
    const cells = [make('a', { 'read-only': 'true' }), make('b'), make('c'), make('ex01', { envir: 'ex01' }), make('clean', { envir: 'clean', inherit: 'false' }), make('hidden', { context: 'setup' })]
    q.page = { cells }
    ctx.innerHeight = 600
    cells.forEach(({ element }, i) => {
      Object.defineProperty(element, 'offsetWidth', { value: 500, configurable: true })
      element.getBoundingClientRect = () => ({ top: 200 * i, bottom: 200 * i + 100 })
      ctx.document.body.append(element)
    })
    const found = (envir) => q.cellFor(envir)?.label
    expect(found(), 'the closest one to the middle').toBe('b')
    expect([found('ex01'), found('clean'), found('gone')]).toEqual(['ex01', 'clean', undefined])
    cells[3].element.dispatchEvent(new ctx.Event('pointerdown', { bubbles: true }))
    expect(found(), 'one that sees the shared variables').toBe('ex01')
    expect(found('clean')).toBe('clean')
    ctx.document.body.insertAdjacentHTML('beforeend', '<div id="tab" class="tab-pane"></div>')
    ctx.document.getElementById('tab').append(cells[3].element)
    expect(found(), 'not one in a closed tab').toBe('b')
    ctx.document.getElementById('tab').classList.add('active')
    expect(found()).toBe('ex01')
    // As far slides are
    Object.defineProperty(cells[1].element, 'offsetWidth', { value: 0 })
    cells[3].element.hidden = true
    expect(found()).toBe('c')
  })

  it('copy writes the code to the clipboard and shows a check for 2 s', async () => {
    vi.useFakeTimers()
    const cell = interactive({}, 'x = 1')
    const copy = $(cell, '#qpyodide-button-copy-3')
    copy.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard).toEqual(['x = 1'])
    expect(copy.querySelector('[data-icon=check]')).not.toBe(null)
    await vi.advanceTimersByTimeAsync(1999)
    expect(copy.querySelector('[data-icon=check]')).not.toBe(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(copy.querySelector('[data-icon=check]')).toBe(null)
    expect(copy.querySelector('[data-icon=copy]')).not.toBe(null)
  })

  describe('saved edits', () => {
    const KEY = 'quarto-pyodide:/docs/page.html:unnamed-chunk-1'
    const stored = () => ctx.localStorage.getItem(KEY)
    const save = (code, original = '1 + 1') => ctx.localStorage.setItem(KEY, JSON.stringify({ original, code }))

    it('saves an edit and restores it in the editor, the placeholder and runs', async () => {
      const first = interactive()
      await first.ensureEditor()
      editors[0][1].onChange('2 + 2')
      expect(JSON.parse(stored())).toEqual({ original: '1 + 1', code: '2 + 2' })

      const again = interactive()
      expect(again.element.querySelector('.qpyodide-editor-placeholder').textContent).toBe('2 + 2')
      expect(again.element.querySelector('.qpyodide-cell-status').textContent).toBe('Showing your saved edits')
      expect(again.element.querySelector('.qpyodide-button-reset').hidden).toBe(false)
      again.run()
      expect(engine.calls.at(-1).code).toBe('2 + 2')
      await again.ensureEditor()
      expect(editors[1][1].getValue()).toBe('2 + 2')
    })

    it('ignores edits made to code the author has since changed', () => {
      save('2 + 2', 'old code')
      const cell = interactive()
      expect(cell.code).toBe('1 + 1')
      expect(cell.element.querySelector('.qpyodide-cell-status').textContent).toBe('')
    })

    it('Reset brings back the original and forgets the edit, before the editor exists too', () => {
      save('2 + 2')
      const cell = interactive()
      cell.element.querySelector('.qpyodide-button-reset').click()
      expect(cell.code).toBe('1 + 1')
      expect(cell.element.querySelector('.qpyodide-editor-placeholder').textContent).toBe('1 + 1')
      expect(cell.element.querySelector('.qpyodide-cell-status').textContent).toBe('')
      expect(stored()).toBe(null)
    })

    it('keeps nothing once the code is back to the original', async () => {
      const cell = interactive()
      await cell.ensureEditor()
      editors[0][1].onChange('2')
      editors[0][1].onChange('1 + 1')
      expect(stored()).toBe(null)
    })

    it.each([{ 'save-edits': 'false' }, { 'read-only': 'true' }])('neither saves nor restores with %o', async (options) => {
      save('2 + 2')
      const cell = interactive(options)
      expect(cell.code).toBe('1 + 1')
      await cell.ensureEditor()
      editors[0][1].onChange('3')
      expect(JSON.parse(stored()).code).toBe('2 + 2')
    })

    it('still works when the browser blocks storage', async () => {
      Object.defineProperty(ctx, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
      const cell = interactive()
      await cell.ensureEditor()
      expect(() => editors[0][1].onChange('3')).not.toThrow()
      expect(() => cell.reset()).not.toThrow()
    })
  })

  describe('input()', () => {
    it('only interactive cells may ask', () => {
      interactive().run()
      expect(engine.calls[0].options.input).toBe(true)
      q.createCell({ id: 4, code: 'x', options: { ...OPTIONS, context: 'output' } }, engine).runStartup()
      expect(engine.calls[1].options.input).toBe(false)
    })

    it('says it is waiting until answered, and leaves that time out of the clock', () => {
      vi.useFakeTimers()
      const cell = interactive()
      ctx.document.body.appendChild(cell.element)
      const replies = []
      cell.run()
      engine.calls[0].handlers.onStart()
      vi.advanceTimersByTime(1000)
      engine.calls[0].handlers.onInput('Name? ', (text) => replies.push(text))
      vi.advanceTimersByTime(3000)
      expect(activity(cell)).toBe('Waiting for your answer')
      expect(clock(cell)).toBe('')
      const box = $(cell, '.qpyodide-output-input input')
      expect(ctx.document.activeElement).toBe(box)
      box.value = 'Ada'
      $(cell, 'form').dispatchEvent(new ctx.Event('submit', { cancelable: true }))
      expect(replies).toEqual(['Ada'])
      expect(activity(cell)).toBe('Running')
      expect(clock(cell)).toBe('1 s')
    })

    it('scrolls to the question only while its cell is on screen', () => {
      const scrolled = []
      ctx.HTMLElement.prototype.scrollIntoView = function (options) { scrolled.push([this.className, options]) }
      const ask = (top, bottom) => {
        const cell = interactive()
        ctx.document.body.append(cell.element)
        cell.element.getBoundingClientRect = () => ({ top, bottom })
        cell.run()
        engine.calls.at(-1).handlers.onInput('', () => {})
        cell.element.remove()
      }
      ask(-900, -100)
      ask(ctx.innerHeight + 10, ctx.innerHeight + 500)
      expect(scrolled).toEqual([])
      ask(ctx.innerHeight - 50, ctx.innerHeight + 500)
      expect(scrolled).toEqual([['qpyodide-output-input', { block: 'nearest' }]])
    })

    it('does not take focus from another part of the page, or at startup', () => {
      const other = ctx.document.createElement('textarea')
      const cell = interactive({ autorun: 'true' })
      ctx.document.body.append(other, cell.element)
      cell.runStartup()
      engine.calls[0].handlers.onInput('', () => {})
      expect(ctx.document.activeElement).toBe(ctx.document.body)
      finish(engine.calls[0])
      other.focus()
      cell.run()
      engine.calls[1].handlers.onInput('', () => {})
      expect(ctx.document.activeElement).toBe(other)
    })

    // Safari gives a clicked button's focus to the nearest focusable parent,
    // which on a Quarto page is <main>.
    it('takes focus from an element the cell sits in', () => {
      const main = ctx.document.createElement('main')
      main.tabIndex = -1
      const cell = interactive()
      main.append(cell.element)
      ctx.document.body.append(main)
      main.focus()
      cell.run()
      engine.calls[0].handlers.onInput('', () => {})
      expect(ctx.document.activeElement).toBe($(cell, '.qpyodide-output-input input'))
    })

    it('a stopped run takes its input box away', () => {
      const cell = interactive()
      cell.run()
      engine.calls[0].handlers.onInput('Name? ', () => {})
      finish(engine.calls[0], { ...OK, ok: false, stopped: true })
      expect($(cell, 'form')).toBe(null)
    })
  })

  it('says that it is Python only on pages that have R cells too', () => {
    expect($(interactive(), '.qpyodide-language')).toBe(null)
    ctx.document.body.insertAdjacentHTML('beforeend', '<div id="qwebr-insertion-location-1"></div>')
    const cell = q.createCell({ id: 4, code: 'x', options: OPTIONS }, engine)
    const logo = $(cell, '.qpyodide-language')
    expect([logo.title, logo.getAttribute('role'), logo.getAttribute('aria-label')]).toEqual(['Python', 'img', 'Python'])
    expect(logo.querySelector('i').dataset.icon).toBe('python')
    expect($(cell, '.qpyodide-language + .qpyodide-button-run')).not.toBe(null)
  })

  it('says so on every page, or on none, if the document asks for it', () => {
    const logos = (showLanguageLogo) => q.createCell({ id: 4, code: 'x', options: OPTIONS }, engine, { showLanguageLogo }).element.querySelectorAll('.qpyodide-language').length
    expect([logos('auto'), logos('true'), logos('false')]).toEqual([0, 1, 0])
    ctx.document.body.insertAdjacentHTML('beforeend', '<div id="qwebr-insertion-location-1"></div>')
    expect([logos('auto'), logos('true'), logos('false')]).toEqual([1, 1, 0])
  })

  it('numbers its runs in the order they start, counting afresh after a restart', () => {
    const [a, b] = [interactive(), q.createCell({ id: 4, code: 'x', options: OPTIONS }, engine)]
    const numbers = () => [a, b].map((cell) => cell.element.querySelector('.qpyodide-run-number').textContent)
    expect(numbers()).toEqual(['', ''])
    a.run()
    b.run()
    expect(numbers(), 'a queued cell has no number yet').toEqual(['', ''])
    const [first, second] = engine.calls
    second.handlers.onStart()
    finish(second)
    first.handlers.onStart()
    finish(first)
    expect(numbers()).toEqual(['Run [2]', 'Run [1]'])
    expect(a.element.querySelector('.qpyodide-run-number').title).toBe('Run 2 since Python started')

    a.run()
    expect(numbers(), 'the old number stays as long as the old output does').toEqual(['Run [2]', 'Run [1]'])
    engine.calls[2].handlers.onStart()
    finish(engine.calls[2])
    expect(numbers()).toEqual(['Run [3]', 'Run [1]'])

    engine.restart()
    expect(numbers()).toEqual(['', ''])
    b.run()
    engine.calls[3].handlers.onStart()
    expect(numbers()).toEqual(['', 'Run [1]'])
  })

  it('does not count the setup and output cells, which nobody ran', () => {
    for (const context of ['setup', 'output']) q.createCell({ id: 9, code: 'y', options: { ...OPTIONS, context } }, engine).runStartup()
    for (const call of engine.calls) call.handlers.onStart()
    expect(engine.runCount).toBe(0)
  })
})
