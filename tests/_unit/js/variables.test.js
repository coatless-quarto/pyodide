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
      tables: [],
      requestTable(table) { this.tables.push(table) },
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

  describe('opening a table', () => {
    const DF = { name: 'df', type: 'DataFrame', value: '250 rows × 2 columns', table: true, envir: 'ex01' }
    const LIST = [int('x', 1), DF]
    const part = (start, count, more = {}) => ({
      type: 'DataFrame', size: '250 rows × 2 columns', rows: 250, columns: 2, width: 2, start, count, types: ['int64', 'str'],
      html: `<div><style>td { color: red }</style><table class="dataframe"><thead><tr><th></th><th>n</th><th>t</th></tr></thead>
        <tbody><tr><th>${start}</th><td>1</td><td>a</td></tr></tbody></table></div>`,
      ...more,
    })
    const answer = (table, { envir = 'ex01', name = 'df' } = {}) => engine.emit('table', { envir, name, table })
    const heading = () => $('#qpyodide-variables h2').textContent
    const button = (label) => $(`#qpyodide-variables button[aria-label="${label}"]`)
    const open = (table = part(0, 100)) => {
      view.toggle()
      engine.emit('variables', LIST)
      button('View df in ex01').focus()
      button('View df in ex01').click()
      answer(table)
    }

    it('is offered for tables alone, on the whole row', () => {
      view.toggle()
      engine.emit('variables', LIST)
      expect([...ctx.document.querySelectorAll('tbody button')].map((each) => each.textContent)).toEqual(['df'])
      rows()[1].click()
      expect(engine.tables).toEqual([])
      rows()[3].lastChild.click()
      expect(engine.tables).toEqual([{ envir: 'ex01', name: 'df', start: 0 }])
      expect(heading(), 'the list stays until the table is there').toBe('Python variables')
    })

    it('takes the place of the list', () => {
      open()
      expect(heading()).toBe('df DataFrame in ex01, 250 rows × 2 columns')
      expect([...ctx.document.querySelectorAll('.qpyodide-table thead th')].map((title) => title.textContent)).toEqual(['', 'nint64', 'tstr'])
      expect($('.qpyodide-table tbody').textContent.trim()).toBe('01a')
      expect($('.qpyodide-table style'), 'would restyle the page').toBe(null)
      expect(ctx.document.activeElement).toBe(button('Back to all variables'))
      button('Back to all variables').click()
      expect(heading()).toBe('Python variables')
      expect(table()).toHaveLength(4)
      expect(ctx.document.activeElement).toBe(button('View df in ex01'))
      expect(button('Back to all variables')).toBe(null)
    })

    it('goes through a long one in parts', () => {
      open()
      const position = () => $('.qpyodide-table-position').textContent
      expect(position()).toBe('Rows 1 to 100 of 250')
      expect(button('Previous rows').disabled).toBe(true)
      button('Next rows').click()
      expect(engine.tables.at(-1)).toEqual({ envir: 'ex01', name: 'df', start: 100 })
      answer(part(100, 100))
      expect(position()).toBe('Rows 101 to 200 of 250')
      button('Next rows').click()
      answer(part(200, 50))
      expect(position()).toBe('Rows 201 to 250 of 250')
      expect(button('Next rows').disabled).toBe(true)
      button('Previous rows').click()
      expect(engine.tables.at(-1).start, 'Python finds the part with this row').toBe(199)
      answer(part(0, 3, { rows: 3 }))
      expect($('.qpyodide-table-position'), 'all of it is there').toBe(null)
      answer(part(0, 3, { rows: 3, columns: 1000, width: 100, types: null }))
      expect(position()).toBe('First 100 of 1,000 columns')
    })

    it('follows the cells, and goes back once the table is gone', () => {
      open()
      const before = engine.requests
      engine.emit('ran')
      expect(engine.tables).toHaveLength(2)
      expect(engine.requests, 'so that the list is ready too').toBe(before + 1)
      engine.emit('variables', [int('x', 2), DF])
      expect(heading(), 'the list waits').toMatch(/^df/)
      answer(part(0, 7, { size: '7 rows × 2 columns' }))
      expect(heading()).toContain('7 rows')
      engine.emit('table', { envir: undefined, name: 'df', table: part(0, 9) })
      expect(heading(), 'another variable of that name').toContain('7 rows')
      answer(null)
      expect(heading()).toBe('Python variables')
      expect(rows()[1].classList.contains('qpyodide-changed'), 'x has changed since the list was open').toBe(true)
    })

    it('ends when Python restarts or a cell asks for its variables', () => {
      open()
      engine.emit('restarting')
      expect(heading()).toBe('Python variables')
      expect(note()).toBe('Python is starting.')
      engine.emit('ran')
      expect(engine.tables).toHaveLength(1)
      view.toggle()
      open()
      view.openAt('ex01')
      expect(heading()).toBe('Python variables')
      expect(table()).toHaveLength(4)
    })

    it('says when it has to wait, or cannot show it', () => {
      view.toggle()
      engine.emit('variables', LIST)
      engine.active = {}
      button('View df in ex01').click()
      expect(note()).toBe('Waiting for the running cell.')
      expect(button('Back to all variables')).not.toBe(null)
      answer({ error: 'ValueError: no' })
      expect(note()).toBe("Python couldn't show this one. ValueError: no")
    })

    it('starts at the top, and the list is where it was afterwards', () => {
      const list = () => $('.qpyodide-variables-list')
      view.toggle()
      engine.emit('variables', LIST)
      list().scrollTop = 80
      button('View df in ex01').click()
      answer(part(0, 100))
      expect(list().scrollTop).toBe(0)
      Object.assign(list(), { scrollTop: 50, scrollLeft: 30 })
      answer(part(0, 100))
      expect([list().scrollTop, list().scrollLeft], 'after another run').toEqual([50, 30])
      answer(part(100, 100))
      expect([list().scrollTop, list().scrollLeft], 'the next rows').toEqual([0, 30])
      button('Back to all variables').click()
      expect(list().scrollTop).toBe(80)
    })

    it('a cell that asks for its variables still gets to them', () => {
      open()
      ctx.Element.prototype.getBoundingClientRect = function () { return { top: this.tagName === 'TR' ? 40 : 0 } }
      view.openAt('ex01')
      expect($('.qpyodide-variables-list').scrollTop).toBe(40)
    })

    it('Escape goes back first', () => {
      open()
      const escape = () => ctx.document.activeElement.dispatchEvent(new ctx.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      escape()
      expect(heading()).toBe('Python variables')
      escape()
      expect($('#qpyodide-variables')).toBe(null)
    })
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
