import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

class FakeEngine {
  constructor() {
    this.calls = []
    this.state = 'ready'
    this.canInterrupt = false
  }

  on() {
    return this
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
    ctx = loadBrowserScripts(['qpyodide-output.js', 'qpyodide-history.js', 'qpyodide-cells.js'], {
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
    await new Promise((resolve) => setTimeout(resolve, 0))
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
    expect(run.textContent.trim()).toBe('Run Code')
    expect(run.title).toBe('Run code (Shift + Enter)')
    expect(run.disabled).toBe(false)

    const stop = $(cell, '#qpyodide-button-stop-3')
    expect(stop.classList.contains('qpyodide-button-stop')).toBe(true)
    expect(stop.getAttribute('aria-label')).toBe('Stop')
    expect(stop.title).toBe('Stop (restarts Python and clears variables)')
    expect(stop.hidden).toBe(true)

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
    const cell = interactive()
    const run = $(cell, '#qpyodide-button-run-3')
    const stop = $(cell, '#qpyodide-button-stop-3')
    run.click()
    expect(run.disabled).toBe(true)
    expect(stop.hidden).toBe(false)
    stop.click()
    expect(engine.calls[0].stops).toBe(1)
    finish(engine.calls[0], { ok: false, error: null, stopped: true, restarted: false, elapsedMs: 0 })
    expect(run.disabled).toBe(false)
    expect(stop.hidden).toBe(true)
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Stopped')
  })

  it('passes run options parsed from the cell options', () => {
    const cell = interactive({ label: 'fig', warning: 'false', 'fig-width': '4', 'fig-height': '3', dpi: '' })
    cell.run()
    expect(engine.calls[0].options).toEqual({ label: 'fig', warning: false, figWidth: 4, figHeight: 3, dpi: null, input: true })
    expect(engine.calls[0].code).toBe('1 + 1')
  })

  it('status walks Waiting → Running… 2 s → Done in 2.0 s', () => {
    vi.useFakeTimers()
    engine.state = 'starting'
    const cell = interactive()
    const status = $(cell, '#qpyodide-cell-status-3')
    cell.run()
    const call = engine.calls[0]
    call.handlers.onQueued()
    expect(status.textContent).toBe('Waiting for Python to start…')
    engine.state = 'ready'
    call.handlers.onStart()
    expect(status.textContent).toBe('')
    vi.advanceTimersByTime(999)
    expect(status.textContent).toBe('')
    vi.advanceTimersByTime(1)
    expect(status.textContent).toBe('Running… 1 s')
    vi.advanceTimersByTime(1000)
    expect(status.textContent).toBe('Running… 2 s')
    finish(call, { ...OK, elapsedMs: 2000 })
    expect(status.textContent).toBe('Done in 2.0 s')
    vi.advanceTimersByTime(5000)
    expect(status.textContent).toBe('Done in 2.0 s')
  })

  it('shows Queued when Python is ready but busy', () => {
    const cell = interactive()
    cell.run()
    engine.calls[0].handlers.onQueued()
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Queued')
  })

  it('shows Loading pandas, numpy… on packages', () => {
    const cell = interactive()
    cell.run()
    engine.calls[0].handlers.onPackages(['pandas', 'numpy'])
    expect($(cell, '#qpyodide-cell-status-3').textContent).toBe('Loading pandas, numpy…')
  })

  it('keeps Loading pandas… while packages load, then ticks Running…', () => {
    vi.useFakeTimers()
    const cell = interactive()
    const status = $(cell, '#qpyodide-cell-status-3')
    cell.run()
    const call = engine.calls[0]
    call.handlers.onStart()
    call.handlers.onPackages(['pandas'])
    vi.advanceTimersByTime(3000)
    expect(status.textContent).toBe('Loading pandas…')
    call.handlers.onLoaded()
    expect(status.textContent).toBe('Running… 3 s')
    vi.advanceTimersByTime(1000)
    expect(status.textContent).toBe('Running… 4 s')
    finish(call, { ...OK, elapsedMs: 4500 })
    expect(status.textContent).toBe('Done in 4.5 s')
  })

  it('logs the run to history when it starts', () => {
    const cell = interactive({ label: 'demo' })
    cell.run()
    expect(q.history.entries).toHaveLength(0)
    engine.calls[0].handlers.onStart()
    expect(q.history.entries).toHaveLength(1)
    expect(q.history.entries[0]).toMatchObject({ label: 'demo', code: '1 + 1' })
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

  it('clears the previous output when a new run is requested', () => {
    const cell = interactive()
    cell.run()
    engine.calls[0].handlers.onStream('stdout', 'old')
    finish(engine.calls[0])
    cell.run()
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

  it('creates the editor immediately without IntersectionObserver', async () => {
    load({ IntersectionObserver: undefined })
    interactive()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(editors).toHaveLength(1)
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

  it('reset restores the original code', async () => {
    const cell = interactive()
    await intersect(cell)
    editors[0][1].setValue('changed')
    $(cell, '#qpyodide-button-reset-3').click()
    expect(cell.code).toBe('1 + 1')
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
    expect(placeholder.querySelector('.fa-brands.fa-python')).not.toBe(null)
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

  it('runOptionsFor parses numbers and turns blanks into null', () => {
    expect(q.runOptionsFor({ label: 'a', warning: 'true', 'fig-width': '6.5', 'fig-height': '', dpi: '144' }))
      .toEqual({ label: 'a', warning: true, figWidth: 6.5, figHeight: null, dpi: 144 })
    expect(q.runOptionsFor({ label: 'b', warning: 'false', 'fig-width': 'wide', 'fig-height': undefined, dpi: '' }))
      .toEqual({ label: 'b', warning: false, figWidth: null, figHeight: null, dpi: null })
  })

  it('copy writes the code to the clipboard and shows a check for 2 s', async () => {
    vi.useFakeTimers()
    const cell = interactive({}, 'x = 1')
    const copy = $(cell, '#qpyodide-button-copy-3')
    copy.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard).toEqual(['x = 1'])
    expect(copy.querySelector('.fa-check')).not.toBe(null)
    await vi.advanceTimersByTimeAsync(1999)
    expect(copy.querySelector('.fa-check')).not.toBe(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(copy.querySelector('.fa-check')).toBe(null)
    expect(copy.querySelector('.fa-copy')).not.toBe(null)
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

    it('shows Waiting for input until answered, then the running time', () => {
      vi.useFakeTimers()
      const cell = interactive()
      ctx.document.body.appendChild(cell.element)
      const replies = []
      cell.run()
      engine.calls[0].handlers.onStart()
      engine.calls[0].handlers.onInput('Name? ', (text) => replies.push(text))
      vi.advanceTimersByTime(3000)
      expect($(cell, '.qpyodide-cell-status').textContent).toBe('Waiting for input')
      expect($(cell, '.qpyodide-cell-status').classList.contains('qpyodide-cell-status-waiting')).toBe(true)
      const box = $(cell, '.qpyodide-output-input input')
      expect(ctx.document.activeElement).toBe(box)
      box.value = 'Ada'
      $(cell, 'form').dispatchEvent(new ctx.Event('submit', { cancelable: true }))
      expect(replies).toEqual(['Ada'])
      expect($(cell, '.qpyodide-cell-status').textContent).toBe('Running… 3 s')
      expect($(cell, '.qpyodide-cell-status').classList.contains('qpyodide-cell-status-waiting')).toBe(false)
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
})
