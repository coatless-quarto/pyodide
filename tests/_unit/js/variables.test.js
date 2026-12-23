import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const int = (name, value) => ({ name, type: 'int', value: String(value) })

describe('the Python variables window', () => {
  let ctx
  let engine
  let view

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-variables.js'], { bodyHtml: '<a id="opener" href="#">View variables</a>' })
    const listeners = {}
    engine = {
      state: 'ready',
      requests: 0,
      on(event, handler) { (listeners[event] ??= []).push(handler); return this },
      emit(event, ...args) { for (const handler of listeners[event] ?? []) handler(...args) },
      requestVariables() { this.requests += 1 },
    }
    view = new ctx.qpyodide.VariablesView(engine)
  })

  const $ = (selector) => ctx.document.querySelector(selector)
  const rows = () => [...ctx.document.querySelectorAll('#qpyodide-variables tbody tr')]
  const table = () => rows().map((row) => [...row.children].map((cell) => cell.textContent))
  const note = () => $('#qpyodide-variables p')?.textContent

  it('asks Python only while it is open', () => {
    expect($('#qpyodide-variables')).toBe(null)
    engine.emit('ran')
    expect(engine.requests).toBe(0)
    view.toggle()
    expect(engine.requests).toBe(1)
    engine.emit('ran')
    expect(engine.requests).toBe(2)
    view.toggle()
    expect($('#qpyodide-variables')).toBe(null)
    engine.emit('ran')
    expect(engine.requests).toBe(2)
    view.toggle()
    engine.emit('ran')
    expect(engine.requests, 'opened twice, asked once each').toBe(4)
  })

  it('shows name, type and value', () => {
    view.toggle()
    engine.emit('variables', [int('a', 1), { name: 'df', type: 'DataFrame', value: '344 rows × 8 columns' }])
    expect($('#qpyodide-variables h2').textContent).toBe('Python variables')
    expect(table()).toEqual([['a', 'int', '1'], ['df', 'DataFrame', '344 rows × 8 columns']])
    expect(rows()[1].lastChild.title, 'long values are cut off').toBe('344 rows × 8 columns')
  })

  it('marks what the last run changed', () => {
    view.toggle()
    const changed = () => rows().filter((row) => row.classList.contains('qpyodide-changed')).map((row) => row.firstChild.textContent)
    engine.emit('variables', [int('a', 1), int('b', 1)])
    expect(changed(), 'nothing is news when it opens').toEqual([])
    engine.emit('variables', [int('a', 2), int('b', 1), int('c', 1)])
    expect(changed()).toEqual(['a', 'c'])
  })

  it('lists each environment under its name, once a page has any', () => {
    const headings = () => [...ctx.document.querySelectorAll('#qpyodide-variables th[scope="rowgroup"]')].map((title) => title.textContent)
    view.toggle()
    engine.emit('variables', [int('x', 1)])
    expect(headings()).toEqual([])
    engine.emit('variables', [int('x', 1), { ...int('x', 5), envir: 'exercise-1' }, { ...int('y', 6), envir: 'exercise-1' }])
    expect(table()).toEqual([['global'], ['x', 'int', '1'], ['exercise-1'], ['x', 'int', '5'], ['y', 'int', '6']])
    expect(headings()).toEqual(['global', 'exercise-1'])
    const changed = () => rows().map((row) => row.classList.contains('qpyodide-changed'))
    engine.emit('variables', [int('x', 1), { ...int('x', 7), envir: 'exercise-1' }, { ...int('y', 6), envir: 'exercise-1' }])
    expect(changed(), 'only the x of the exercise').toEqual([false, false, false, true, false])
    engine.emit('variables', [{ ...int('x', 7), envir: 'exercise-1' }])
    expect(headings(), 'says where they are').toEqual(['exercise-1'])
  })

  it('opens for a cell too, and stays open', () => {
    view.openAt('exercise-1')
    view.openAt('exercise-2')
    expect(ctx.document.querySelectorAll('#qpyodide-variables')).toHaveLength(1)
    engine.emit('variables', [{ ...int('y', 6), envir: 'exercise-2' }])
    expect(table()).toEqual([['exercise-2'], ['y', 'int', '6']])
  })

  it('says so when the environment of a cell is empty', () => {
    const EMPTY = 'No variables yet. Run a cell that creates some.'
    view.environments = ['ex01', 'ex02', 'ex03']
    view.openAt('ex02')
    const others = [int('x', 1), { ...int('b', 3), envir: 'ex03' }, { ...int('a', 2), envir: 'ex01' }]
    engine.emit('variables', others)
    expect(table(), 'in the order of the page').toEqual([
      ['global'], ['x', 'int', '1'], ['ex01'], ['a', 'int', '2'], ['ex02'], [EMPTY], ['ex03'], ['b', 'int', '3'],
    ])
    engine.emit('variables', others)
    expect(table(), 'still after another cell has run').toContainEqual(['ex02'])
    engine.emit('variables', [...others, { ...int('c', 4), envir: 'ex02' }])
    expect(table()).not.toContainEqual([EMPTY])
    expect(table()).toContainEqual(['c', 'int', '4'])
    view.toggle()
    view.toggle()
    engine.emit('variables', others)
    expect(table(), 'only when asked').not.toContainEqual(['ex02'])
    view.openAt('ex02')
    engine.emit('variables', [])
    expect(table()).toEqual([['ex02'], [EMPTY]])
  })

  it('says why it is empty', () => {
    engine.state = 'starting'
    view.toggle()
    expect(note()).toBe('Python is starting.')
    engine.state = 'ready'
    engine.emit('ready')
    expect(engine.requests).toBe(2)
    engine.emit('variables', [])
    expect(note()).toBe('No variables yet. Run a cell that creates some.')
    engine.emit('variables', [int('a', 1)])
    expect(note()).toBe(undefined)
    // The engine says so while it still counts as ready.
    engine.emit('restarting')
    expect(table()).toEqual([])
    expect(note()).toBe('Python is starting.')
    engine.emit('fatal')
    expect(note()).toBe("Python couldn't start.")
    view.toggle()
    engine.state = 'failed'
    view.toggle()
    expect(note()).toBe("Python couldn't start.")
  })

  it('takes the focus and gives it back', () => {
    $('#opener').focus()
    view.toggle()
    expect(ctx.document.activeElement.getAttribute('aria-label')).toBe('Close Python variables')
    const escape = new ctx.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    ctx.document.activeElement.dispatchEvent(escape)
    expect($('#qpyodide-variables')).toBe(null)
    expect(ctx.document.activeElement.id).toBe('opener')
  })

  it('shares its corner with the same window of quarto-webr', () => {
    const dock = ctx.document.createElement('div')
    dock.className = 'quarto-variables'
    ctx.document.body.append(dock)
    view.toggle()
    expect(ctx.document.querySelectorAll('.quarto-variables')).toHaveLength(1)
    expect(dock.querySelector('#qpyodide-variables')).not.toBe(null)
  })
})
