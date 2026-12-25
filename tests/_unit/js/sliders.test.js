import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const OPTIONS = { context: 'interactive', autorun: 'false', label: 'wait', classes: '', results: 'markup', output: 'true' }
const OK = { ok: true, error: null, stopped: false, restarted: false, elapsedMs: 200 }
const CODE = 'hist(waiting, bins=20)'
const BINS = { name: 'bins', min: 5, max: 50 }

/** An editor with as much of Monaco as sliders take */
function editorOf(code, onChange) {
  const editor = {
    value: code, stops: 0,
    getValue: () => editor.value,
    setValue: (value) => { editor.value = value; onChange(value) },
    getModel: () => ({
      getPositionAt: (offset) => ({ lineNumber: 1, column: offset + 1 }),
      pushStackElement: () => { editor.stops += 1 },
      pushEditOperations: (_, [{ range, text }]) => {
        editor.setValue(editor.value.slice(0, range.startColumn - 1) + text + editor.value.slice(range.endColumn - 1))
      },
    }),
  }
  return editor
}

describe('sliders', () => {
  let q
  let ctx
  let engine
  let calls

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-output.js', 'qpyodide-plots.js', 'qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-variables.js', 'qpyodide-sliders.js', 'qpyodide-cells.js'], {
      globals: {
        setInterval: (...args) => setInterval(...args), clearInterval: (...args) => clearInterval(...args),
        setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
      },
    })
    q = ctx.qpyodide
    q.createEditor = async (container, { code, onChange }) => editorOf(code, onChange)
    calls = []
    const restarting = []
    engine = {
      state: 'ready', runCount: 0, on: (event, handler) => restarting.push(handler),
      restart: () => { engine.runCount = 0; restarting.forEach((handler) => handler()) },
      run: (code, options, handlers) => { calls.push({ code, handlers }); return { id: calls.length, stop() {}, done: new Promise(() => {}) } },
    }
  })
  afterEach(() => vi.useRealTimers())

  const cellOf = (code = CODE, sliders = [BINS], options = {}) => q.createCell({ id: 3, code, sliders, options: { ...OPTIONS, ...options } }, engine)
  const range = (cell, n = 0) => cell.element.querySelectorAll('.qpyodide-slider input')[n]
  const shown = (cell, n = 0) => cell.element.querySelectorAll('.qpyodide-slider output')[n].textContent
  const move = (input, value) => { input.value = value; input.dispatchEvent(new ctx.Event('input', { bubbles: true })) }
  const finish = async (call, text, result = OK) => {
    call.handlers.onStart()
    if (text) call.handlers.onStream('stdout', text)
    call.handlers.onDone(result)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it.each([
    ['hist(x, bins=20)', 20], ['bins = 12.5\nhist(x, bins)', 12.5], ['f(bins=-3)', -3], ['f(bins=.5)', 0.5], ['f(bins=1e3)', 1000],
    ['# bins = 3\nf("bins = 4", bins = 5)', 5], ['"""\nbins = 3\n"""\nbins = 6', 6], ["f('it\\'s bins=1', bins=7)", 7], ['f(nbins=1, bins=2)', 2],
    ['opt.bins = 1\nbins = 2', 2], ['bins == 3', null], ['f(bins=n)', null], ['f(bins=20n)', null], ['f(bins=1_000)', null], ['# bins = 3', null], ['', null],
  ])('finds the number that %j sets', (code, value) => {
    const found = q.findNumber(code, 'bins')
    expect(found?.value ?? null).toBe(value)
    if (found) expect(Number(code.slice(found.start, found.end))).toBe(value)
  })

  it('goes in whole steps between whole numbers, and else in about a hundred', () => {
    expect(q.stepFor({ min: 5, max: 50 })).toBe(1)
    expect(q.stepFor({ min: 0.5, max: 4 })).toBe(0.05)
    expect(q.stepFor({ min: 0, max: 0.02 })).toBe(0.0002)
    expect(q.stepFor({ min: 0.001, max: 0.02 })).toBe(0.0002)
    expect(q.stepFor({ min: 5, max: 50, step: 5 })).toBe(5)
  })

  it('has a slider for each name, between the buttons and the code', () => {
    const cell = cellOf('f(bins=20, size=1.5)', [BINS, { name: 'size', min: 0.5, max: 4, step: 0.1 }])
    expect(cell.element.querySelector('.qpyodide-editor-toolbar + .qpyodide-sliders + .qpyodide-editor')).not.toBe(null)
    expect([...cell.element.querySelectorAll('.qpyodide-slider')].map((row) => row.textContent)).toEqual(['bins20', 'size1.5'])
    const input = range(cell, 1)
    expect([input.min, input.max, input.step, input.value]).toEqual(['0.5', '4', '0.1', '1.5'])
    expect(input.labels[0].textContent).toBe('size')
    expect([...cell.element.querySelectorAll('.qpyodide-slider output')].map((output) => output.style.minWidth), 'room for any value').toEqual(['2ch', '3ch'])
    expect(cellOf(CODE, null).element.querySelector('.qpyodide-sliders')).toBe(null)
  })

  it('changes only its number and runs the cell, also before there is an editor', () => {
    const cell = cellOf()
    move(range(cell), '30')
    expect(cell.code).toBe('hist(waiting, bins=30)')
    expect(cell.element.querySelector('.qpyodide-editor-placeholder').textContent).toBe('hist(waiting, bins=30)')
    expect(calls.map(({ code }) => code)).toEqual(['hist(waiting, bins=30)'])
    expect(shown(cell)).toBe('30')
    expect(cell.element.querySelector('.qpyodide-button-reset').hidden).toBe(false)
  })

  it('keeps what a slider did while its editor was loading', async () => {
    const cell = cellOf()
    const loading = cell.ensureEditor()
    move(range(cell), '30')
    await loading
    expect(cell.editor.getValue()).toBe('hist(waiting, bins=30)')
  })

  it('works on whatever the reader writes', async () => {
    const cell = cellOf()
    const editor = await cell.ensureEditor()
    editor.setValue('hist(waiting, color="tomato", bins=12)')
    expect([range(cell).value, shown(cell)]).toEqual(['12', '12'])
    move(range(cell), '40')
    expect(editor.value).toBe('hist(waiting, color="tomato", bins=40)')
    editor.setValue('hist(waiting, bins=90)')
    expect([range(cell).value, shown(cell)], 'past its end').toEqual(['50', '90'])
  })

  it('is off without a number, until Reset brings it back', async () => {
    const cell = cellOf()
    const editor = await cell.ensureEditor()
    const note = cell.element.querySelector('.qpyodide-slider-note')
    expect(note.hidden).toBe(true)
    editor.setValue('hist(waiting)')
    expect([range(cell).disabled, shown(cell), note.hidden]).toEqual([true, '', false])
    expect(note.textContent).toBe('The slider needs bins = and a number in the code.')
    cell.reset()
    expect([range(cell).disabled, shown(cell), note.hidden]).toEqual([false, '20', true])
  })

  it('makes a whole drag one step to undo', async () => {
    const cell = cellOf()
    const editor = await cell.ensureEditor()
    move(range(cell), '21')
    move(range(cell), '22')
    expect(editor.stops).toBe(1)
    range(cell).dispatchEvent(new ctx.Event('change', { bubbles: true }))
    expect(editor.stops).toBe(2)
  })

  it('runs once at a time and ends with the last value', async () => {
    const cell = cellOf()
    for (const value of ['21', '22', '23']) move(range(cell), value)
    expect(calls).toHaveLength(1)
    await finish(calls[0], '21')
    expect(calls.map(({ code }) => code)).toEqual(['hist(waiting, bins=21)', 'hist(waiting, bins=23)'])
    await finish(calls[1], '23')
    expect(calls).toHaveLength(2)
  })

  it('stays with the last value when the reader stops', async () => {
    const cell = cellOf()
    move(range(cell), '21')
    move(range(cell), '22')
    await finish(calls[0], '', { ...OK, ok: false, stopped: true })
    expect(calls).toHaveLength(1)
  })

  it('shows the old output until there is new', async () => {
    const cell = cellOf()
    const output = () => cell.element.querySelector('.qpyodide-output').textContent
    move(range(cell), '21')
    await finish(calls[0], 'old\n')
    move(range(cell), '22')
    calls[1].handlers.onStart()
    expect(output()).toBe('old\n')
    calls[1].handlers.onStream('stdout', 'new\n')
    cell.renderer.flush()
    expect(output()).toBe('new\n')
    calls[1].handlers.onDone(OK)
    move(range(cell), '23')
    await finish(calls[2], '')
    expect(output(), 'nothing came').toBe('')
  })

  it('leaves Run and the last result alone unless a run takes a while', async () => {
    const cell = cellOf()
    move(range(cell), '21')
    await finish(calls[0], '21')
    const run = cell.element.querySelector('.qpyodide-button-run')
    const status = cell.element.querySelector('.qpyodide-cell-status')
    vi.useFakeTimers()
    move(range(cell), '22')
    expect([run.disabled, status.textContent]).toEqual([false, 'Done in 0.2 s'])
    vi.advanceTimersByTime(500)
    expect([run.disabled, status.textContent]).toEqual([true, ''])
    calls[1].handlers.onStart()
    calls[1].handlers.onDone(OK)
    expect(run.disabled).toBe(false)
  })

  it('counts moves in a row as one run', async () => {
    const cell = cellOf()
    const number = () => cell.element.querySelector('.qpyodide-run-number').textContent
    cell.run()
    await finish(calls.at(-1), '20')
    for (const value of ['21', '22', '23']) {
      move(range(cell), value)
      await finish(calls.at(-1), value)
    }
    expect(number()).toBe('Run [2]')
    expect(q.history.runs.map(({ code, number: n }) => [n, code])).toEqual([[1, CODE], [2, 'hist(waiting, bins=23)']])
    cell.run()
    await finish(calls.at(-1), '23')
    move(range(cell), '30')
    await finish(calls.at(-1), '30')
    expect(q.history.runs.map(({ number: n }) => n)).toEqual([1, 2, 3, 4])
    engine.restart()
    move(range(cell), '31')
    await finish(calls.at(-1), '31')
    expect(number()).toBe('Run [1]')
    expect(q.history.runs).toHaveLength(5)
  })

  it('works where readers can only look at the code', async () => {
    const cell = cellOf(CODE, [BINS], { 'read-only': 'true' })
    await cell.ensureEditor()
    move(range(cell), '30')
    expect(cell.code).toBe('hist(waiting, bins=30)')
  })

  it('keeps swipes from turning the slide', () => {
    expect(cellOf().element.querySelector('.qpyodide-sliders').hasAttribute('data-prevent-swipe')).toBe(true)
  })
})
