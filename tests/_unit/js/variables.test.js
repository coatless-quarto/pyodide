import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const int = (name, value) => ({ name, type: 'int', value: String(value) })

function makeEngine() {
  const listeners = {}
  return {
    state: 'ready',
    requests: 0,
    on(event, handler) { (listeners[event] ??= []).push(handler); return this },
    emit(event, ...args) { for (const handler of listeners[event] ?? []) handler(...args) },
    requestVariables() { this.requests += 1 },
    parts: [],
    requestPart(part) { this.parts.push(part) },
  }
}

describe('the Python variables window', () => {
  let ctx
  let engine
  let view

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-dialog.js', 'qpyodide-variables.js'])
    ctx.qpyodide.cellFor = () => undefined
    engine = makeEngine()
    view = new ctx.qpyodide.VariablesWindow(engine)
  })

  const $ = (selector) => ctx.document.querySelector(selector)
  const rows = () => [...ctx.document.querySelectorAll('#qpyodide-variables tbody tr')]
  const table = () => rows().map((row) => [...row.children].map((cell) => cell.textContent))
  const note = () => $('#qpyodide-variables p')?.textContent

  it('asks Python only while it is open', () => {
    expect($('#qpyodide-variables')).toBe(null)
    engine.emit('ran')
    expect(engine.requests).toBe(0)
    view.open()
    expect(engine.requests).toBe(1)
    engine.emit('ran')
    expect(engine.requests).toBe(2)
    view.close()
    expect($('#qpyodide-variables')).toBe(null)
    engine.emit('ran')
    expect(engine.requests).toBe(2)
    view.open()
    engine.emit('ran')
    expect(engine.requests, 'opened twice, asked once each').toBe(4)
  })

  it('shows name, type and value', () => {
    view.open()
    engine.emit('variables', [int('a', 1), { name: 'df', type: 'DataFrame', value: '344 rows × 8 columns' }])
    expect($('#qpyodide-variables h2').textContent).toBe('Python variables')
    expect(table()).toEqual([['a', 'int', '1'], ['df', 'DataFrame', '344 rows × 8 columns']])
    expect(rows()[1].lastChild.title, 'long values are cut off').toBe('344 rows × 8 columns')
  })

  it('marks what the last run changed', () => {
    view.open()
    const changed = () => rows().filter((row) => row.classList.contains('qpyodide-changed')).map((row) => row.firstChild.textContent)
    engine.emit('variables', [int('a', 1), int('b', 1)])
    expect(changed(), 'nothing is news when it opens').toEqual([])
    engine.emit('variables', [int('a', 2), int('b', 1), int('c', 1)])
    expect(changed()).toEqual(['a', 'c'])
  })

  it('lists each environment under its name, once a page has any', () => {
    const headings = () => [...ctx.document.querySelectorAll('#qpyodide-variables th[scope="rowgroup"]')].map((title) => title.textContent)
    view.open()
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

  it('lists the environments in the order of the page', () => {
    view.environments = ['ex01', 'ex02', 'ex03']
    view.open()
    engine.emit('variables', [int('x', 1), { ...int('b', 3), envir: 'ex03' }, { ...int('a', 2), envir: 'ex01' }])
    expect(table(), 'without the empty one').toEqual([['global'], ['x', 'int', '1'], ['ex01'], ['a', 'int', '2'], ['ex03'], ['b', 'int', '3']])
  })

  it('keeps its marks when another list on the page asks as well', () => {
    view.open()
    engine.emit('variables', [int('a', 1)])
    engine.emit('variables', [int('a', 2)])
    engine.emit('variables', [int('a', 2)])
    expect(rows()[0].className).toBe('qpyodide-changed')
  })

  it('says why it is empty', () => {
    engine.state = 'starting'
    view.open()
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
    view.close()
    engine.state = 'failed'
    view.open()
    expect(note()).toBe("Python couldn't start.")
  })

  describe('opening a table', () => {
    const DF = { name: 'df', type: 'DataFrame', value: '250 rows × 2 columns', opens: 'table', envir: 'ex01' }
    const LIST = [int('x', 1), DF]
    const part = (start, count, more = {}) => ({
      code: 'df', type: 'DataFrame', size: '250 rows × 2 columns', rows: 250, columns: 2, width: 2, start, count, types: ['int64', 'str'],
      html: `<div><style>td { color: red }</style><table class="dataframe"><thead><tr><th></th><th>n</th><th>t</th></tr></thead>
        <tbody><tr><th>${start}</th><td>1</td><td>a</td></tr></tbody></table></div>`,
      how: { places: [start], rows: [`${start}`], ends: [`${start}`], columns: ['"n"', '"t"'], order: '', forms: {} },
      ...more,
    })
    const answer = (table, { envir = 'ex01', name = 'df', path = engine.parts.at(-1).path } = {}) => engine.emit('part', { view: engine.parts.at(-1).view, envir, name, path, part: table })
    const heading = () => $('#qpyodide-variables h2').textContent
    const button = (label) => $(`#qpyodide-variables button[aria-label="${label}"]`)
    const open = (table = part(0, 100)) => {
      view.open()
      engine.emit('variables', LIST)
      button('View df in ex01').focus()
      button('View df in ex01').click()
      answer(table)
    }

    it('is offered for tables alone, on the whole row', () => {
      view.open()
      engine.emit('variables', LIST)
      expect([...ctx.document.querySelectorAll('tbody button')].map((each) => each.textContent)).toEqual(['df'])
      rows()[1].click()
      expect(engine.parts).toEqual([])
      rows()[3].lastChild.click()
      expect(engine.parts).toEqual([{ view: view.id, envir: 'ex01', name: 'df', path: [], start: 0 }])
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
      expect($('#qpyodide-variables').getAttribute('aria-labelledby')).toBe($('#qpyodide-variables h2').id)
    })

    it('goes through a long one in parts', () => {
      open()
      const position = () => $('.qpyodide-table-position').textContent
      expect(position()).toBe('Rows 1 to 100 of 250')
      expect(button('Previous rows').disabled).toBe(true)
      button('Next rows').click()
      expect(engine.parts.at(-1)).toMatchObject({ envir: 'ex01', name: 'df', start: 100 })
      answer(part(100, 100))
      expect(position()).toBe('Rows 101 to 200 of 250')
      button('Next rows').click()
      answer(part(200, 50))
      expect(position()).toBe('Rows 201 to 250 of 250')
      expect(button('Next rows').disabled).toBe(true)
      button('Previous rows').click()
      expect(engine.parts.at(-1).start, 'Python finds the part with this row').toBe(199)
      answer(part(0, 3, { rows: 3 }))
      expect($('.qpyodide-table-position'), 'all of it is there').toBe(null)
      answer(part(0, 3, { rows: 3, columns: 1000, width: 100, types: null }))
      expect(position()).toBe('First 100 of 1,000 columns')
    })

    it('sorts by a column: up, down, then as it was', () => {
      open()
      const sorted = () => [...ctx.document.querySelectorAll('.qpyodide-table thead th')].map((title) => title.getAttribute('aria-sort'))
      button('Next rows').click()
      answer(part(100, 100))
      expect(sorted()).toEqual([null, null, null])
      button('Sort by t').focus()
      button('Sort by t').click()
      expect(engine.parts.at(-1), 'from the first row').toMatchObject({ start: 0, sort: { column: 1, down: false } })
      answer(part(0, 100))
      expect(sorted()).toEqual([null, null, 'ascending'])
      expect(ctx.document.activeElement, 'to press it again').toBe(button('Sort by t'))
      button('Next rows').click()
      expect(engine.parts.at(-1), 'the others stay sorted').toMatchObject({ start: 100, sort: { column: 1, down: false } })
      answer(part(100, 100))
      engine.emit('ran')
      expect(engine.parts.at(-1)).toMatchObject({ start: 100, sort: { column: 1, down: false } })
      button('Sort by t').click()
      answer(part(0, 100))
      expect(engine.parts.at(-1).sort).toMatchObject({ column: 1, down: true })
      expect(sorted()).toEqual([null, null, 'descending'])
      button('Sort by n').click()
      expect(engine.parts.at(-1).sort).toMatchObject({ column: 0, down: false })
      answer(part(0, 100))
      for (const _ of [1, 2]) button('Sort by n').click()
      answer(part(0, 100))
      expect(engine.parts.at(-1).sort).toBe(undefined)
      expect(sorted()).toEqual([null, null, null])
    })

    it('forgets the order once another column is in that place', () => {
      const OTHER = { html: part(0).html.replace('<th>t</th>', '<th>other</th>') }
      open()
      button('Sort by t').click()
      answer(part(0, 100))
      engine.emit('ran')
      const before = engine.parts.length
      answer(part(0, 100, OTHER))
      expect(engine.parts, 'asks again').toHaveLength(before + 1)
      expect(engine.parts.at(-1).sort).toBe(undefined)
      answer(part(0, 100, OTHER))
      expect(engine.parts).toHaveLength(before + 1)
      button('Back to all variables').click()
      button('View df in ex01').click()
      expect(engine.parts.at(-1).sort).toBe(undefined)
    })

    it('numbers the rows of a table without labels', () => {
      open(part(100, 2, { html: '<table><thead><tr><th>n</th><th>t</th></tr></thead><tbody><tr><td>1</td><td>a</td></tr><tr><td>2</td><td>b</td></tr></tbody></table>', how: { ...part(0, 1).how, places: [100, 7], rows: ['100', '7'] } }))
      expect([...ctx.document.querySelectorAll('.qpyodide-table tbody tr')].map((row) => row.textContent)).toEqual(['1001a', '72b'])
      expect(ctx.document.querySelectorAll('.qpyodide-table thead th')).toHaveLength(3)
    })

    it('does not sort groups of columns, or a single row', () => {
      open(part(0, 100, { types: null }))
      expect(button('Sort by n')).toBe(null)
      answer(part(0, 1, { rows: 1 }))
      expect(button('Sort by n')).toBe(null)
      answer(part(0, 2, { rows: 2, types: ['int64'], width: 1, html: '<table><thead><tr><th></th><th></th></tr></thead><tbody></tbody></table>' }))
      expect(button('Sort by value'), 'a series without a name').not.toBe(null)
    })

    it('follows the cells, and goes back once the table is gone', () => {
      open()
      const before = engine.requests
      engine.emit('ran')
      expect(engine.parts).toHaveLength(2)
      expect(engine.requests, 'so that the list is ready too').toBe(before + 1)
      engine.emit('variables', [int('x', 2), DF])
      expect(heading(), 'the list waits').toMatch(/^df/)
      answer(part(0, 7, { size: '7 rows × 2 columns' }))
      expect(heading()).toContain('7 rows')
      engine.emit('part', { view: engine.parts.at(-1).view, envir: undefined, name: 'df', path: [], part: part(0, 9) })
      expect(heading(), 'another variable of that name').toContain('7 rows')
      answer(null)
      expect(heading()).toBe('Python variables')
      expect(rows()[1].classList.contains('qpyodide-changed'), 'x has changed since the list was open').toBe(true)
    })

    it('ends when Python restarts', () => {
      open()
      engine.emit('restarting')
      expect(heading()).toBe('Python variables')
      expect(note()).toBe('Python is starting.')
      engine.emit('ran')
      expect(engine.parts).toHaveLength(1)
    })

    it('says when it has to wait, or cannot show it', () => {
      view.open()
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
      view.open()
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

    describe('opening a list', () => {
      const CONFIG = { name: 'config', type: 'dict', value: '{...}', opens: 'items' }
      const items = (more = {}) => ({
        code: 'config', type: 'dict', size: '2 items', rows: 2, start: 0, count: 2, items: [int('rank', 2), { name: 'model', type: 'DataFrame', value: '32 rows × 2 columns', opens: 'table' }], ...more,
      })
      const model = (more) => part(0, 32, { code: "config['model']", size: '32 rows × 2 columns', rows: 32, ...more })
      const reply = (part, more = {}) => engine.emit('part', { ...engine.parts.at(-1), ...more, part })
      const openConfig = (list = items()) => {
        view.open()
        engine.emit('variables', [CONFIG])
        button('View config').focus()
        button('View config').click()
        reply(list)
      }

      it('shows its items like the variables', () => {
        openConfig()
        expect(engine.parts).toEqual([{ view: view.id, envir: undefined, name: 'config', path: [], start: 0 }])
        expect(heading()).toBe('config dict, 2 items')
        expect(table()).toEqual([['rank', 'int', '2'], ['model', 'DataFrame', '32 rows × 2 columns']])
        rows()[0].click()
        expect(engine.parts, 'opens nothing').toHaveLength(1)
        expect($('.qpyodide-table-position')).toBe(null)
      })

      it('opens what is in it, and goes back one step at a time', () => {
        openConfig()
        $('.qpyodide-variables-list').scrollTop = 40
        button('View model').focus()
        rows()[1].lastChild.click()
        expect(engine.parts.at(-1)).toEqual({ view: view.id, envir: undefined, name: 'config', path: [1], start: 0 })
        reply(items(), { path: [] })
        expect(heading(), 'an answer that comes late').toMatch(/^config dict/)
        reply(model())
        expect(heading()).toBe("config['model'] DataFrame, 32 rows × 2 columns")
        expect($('.qpyodide-variables-list').scrollTop).toBe(0)
        expect(ctx.document.activeElement).toBe(button('Back to config'))
        button('Back to config').click()
        expect(engine.parts.at(-1)).toMatchObject({ name: 'config', path: [], start: 0 })
        reply(items())
        expect(heading()).toBe('config dict, 2 items')
        expect($('.qpyodide-variables-list').scrollTop).toBe(40)
        expect(ctx.document.activeElement).toBe(button('View model'))
        button('Back to all variables').click()
        expect(heading()).toBe('Python variables')
        expect(ctx.document.activeElement).toBe(button('View config'))
      })

      it('goes through a long one in parts, and opens the right item', () => {
        openConfig(items({ rows: 250, count: 100 }))
        expect($('.qpyodide-table-position').textContent).toBe('Items 1 to 100 of 250')
        button('Next items').click()
        reply(items({ rows: 250, start: 100, count: 100 }))
        button('View model').click()
        expect(engine.parts.at(-1).path).toEqual([101])
        reply(model())
        button('Back to config').click()
        expect(engine.parts.at(-1), 'where the reader was').toMatchObject({ path: [], start: 100 })
      })

      it('goes back to the variables once it is gone, or Python restarts', () => {
        openConfig()
        button('View model').click()
        reply(model())
        engine.emit('ran')
        expect(engine.parts.at(-1).path).toEqual([1])
        reply(null)
        expect(heading()).toBe('Python variables')
        button('View config').click()
        reply(items())
        button('Back to all variables').click()
        expect(heading()).toBe('Python variables')
        button('View config').click()
        reply(items())
        button('View model').click()
        engine.emit('restarting')
        expect(note()).toBe('Python is starting.')
      })

      it('Escape goes back one step', () => {
        openConfig()
        button('View model').click()
        reply(model())
        const escape = () => ctx.document.activeElement.dispatchEvent(new ctx.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        escape()
        reply(items())
        expect(heading()).toMatch(/^config dict/)
        escape()
        expect(heading()).toBe('Python variables')
      })

      it('says when it has to wait', () => {
        openConfig()
        engine.active = {}
        button('View model').click()
        expect(note()).toBe('Waiting for the running cell.')
        button('Back to config').click()
        expect(note()).toBe('Waiting for the running cell.')
        expect(engine.parts.at(-1).path).toEqual([])
      })
    })

    it('opens with the focus on the cross, and leaves it there', async () => {
      const { closer, header } = view.dialog
      // Browsers take the focus away from what leaves the page, even for a moment.
      const removed = []
      new ctx.MutationObserver((moves) => removed.push(...moves.flatMap(({ removedNodes }) => [...removedNodes]))).observe(header, { childList: true })
      open()
      button('Back to all variables').click()
      await new Promise((resolve) => setTimeout(resolve))
      expect(removed.length).toBeGreaterThan(0)
      expect(removed).not.toContain(closer)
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
})

describe('the variables inside a cell', () => {
  const EMPTY = 'No variables yet. Run code that creates some.'
  const table = (name, envir) => ({ name, type: 'DataFrame', value: '3 rows × 2 columns', opens: 'table', ...(envir ? { envir } : {}) })
  const part = {
    code: 'fruit', type: 'DataFrame', size: '3 rows × 2 columns', rows: 3, columns: 2, width: 2, start: 0, count: 3, types: null,
    html: '<table><thead><tr><th></th><th>n</th></tr></thead><tbody><tr><th>0</th><td>1</td></tr></tbody></table>',
    how: { places: [0], rows: ['0'], ends: ['0'], columns: ['"n"'], order: '', forms: {} },
  }
  let ctx
  let engine
  let tag
  let view

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-dialog.js', 'qpyodide-variables.js'], { bodyHtml: '<button id="tag">ex01</button>' })
    engine = makeEngine()
    tag = ctx.document.getElementById('tag')
    view = new ctx.qpyodide.CellVariables(engine, { id: 'v1', envir: 'ex01', tag })
    tag.after(view.root)
    tag.focus()
    tag.click()
  })

  const rows = () => [...view.root.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent))
  const lines = () => [...view.root.querySelectorAll('p')].map((line) => line.textContent)
  const button = (label) => view.root.querySelector(`button[aria-label="${label}"]`)
  const press = (key, target = ctx.document.activeElement) => target.dispatchEvent(new ctx.KeyboardEvent('keydown', { key, bubbles: true }))

  it('open and close with the button', () => {
    expect(view.root.hidden).toBe(false)
    expect(view.root.getAttribute('aria-label')).toBe('Variables in ex01')
    expect(tag.getAttribute('aria-expanded')).toBe('true')
    expect(tag.getAttribute('aria-controls')).toBe('v1')
    expect(ctx.document.activeElement, 'the reader stays where they are').toBe(tag)
    expect(engine.requests).toBe(1)
    tag.click()
    expect(view.root.hidden).toBe(true)
    expect(tag.getAttribute('aria-expanded')).toBe('false')
    engine.emit('ran')
    expect(engine.requests, 'closed').toBe(1)
  })

  it('are those of that environment, then the names it can also use', () => {
    engine.emit('variables', [table('prices'), int('total', 1), int('x', 1), { ...int('x', 5), envir: 'ex01' }, { ...int('y', 6), envir: 'ex02' }])
    expect(rows()).toEqual([['x', 'int', '5']])
    expect(lines()).toEqual(['In ex01', 'Also available: prices, total'])
    engine.emit('variables', [{ ...int('x', 5), envir: 'ex01' }])
    expect(lines()).toEqual(['In ex01'])
    view.inherit = false
    engine.emit('variables', [int('total', 1), { ...int('x', 5), envir: 'ex01' }])
    expect(lines(), 'a clean environment can use no others').toEqual(['In ex01'])
  })

  it('say so when there are none yet', () => {
    engine.emit('variables', [])
    expect(lines()).toEqual([EMPTY])
    engine.emit('variables', [int('total', 1)])
    expect(lines()).toEqual([EMPTY, 'Also available: total'])
    expect(rows()).toEqual([])
    engine.emit('restarting')
    expect(lines()).toEqual(['Python is starting.'])
  })

  it('open tables in the same place, their own and the shared ones', () => {
    engine.emit('variables', [table('prices'), table('fruit', 'ex01')])
    button('View fruit').focus()
    button('View fruit').click()
    expect(engine.parts).toEqual([{ view: view.id, envir: 'ex01', name: 'fruit', path: [], start: 0 }])
    engine.emit('part', { view: view.id, envir: 'ex01', name: 'fruit', path: [], part })
    expect(view.root.querySelector('.qpyodide-cell-variables-title').textContent).toBe('fruit DataFrame, 3 rows × 2 columns')
    expect(ctx.document.activeElement).toBe(button('Back to the variables'))
    press('Escape')
    expect(view.root.querySelector('.qpyodide-cell-variables-title')).toBe(null)
    expect(ctx.document.activeElement).toBe(button('View fruit'))
    button('View prices').click()
    expect(engine.parts.at(-1)).toEqual({ view: view.id, envir: undefined, name: 'prices', path: [], start: 0 })
  })

  it('open lists in the same place, without the names of the columns', () => {
    engine.emit('variables', [{ name: 'config', type: 'dict', value: '', opens: 'items', envir: 'ex01' }])
    button('View config').click()
    engine.emit('part', { view: view.id, envir: 'ex01', name: 'config', path: [], part: { code: 'config', type: 'dict', size: '1 item', rows: 1, start: 0, count: 1, items: [int('rank', 2)] } })
    expect(rows()).toEqual([['rank', 'int', '2']])
    expect(view.root.querySelector('thead').className).toBe('qpyodide-visually-hidden')
    press('Escape', view.list)
    expect(rows()).toEqual([['config', 'dict', '']])
  })

  it('leave the tables of other lists alone', () => {
    const other = new ctx.qpyodide.VariablesWindow(engine)
    other.open()
    engine.emit('variables', [table('fruit', 'ex01')])
    for (const each of [button('View fruit'), other.list.querySelector('button')]) each.click()
    engine.emit('part', { view: view.id, envir: 'ex01', name: 'fruit', path: [], part })
    expect(view.root.querySelector('.qpyodide-table')).not.toBe(null)
    expect(other.list.querySelector('.qpyodide-table')).toBe(null)
  })

  it('close with a cross', () => {
    const closer = view.root.querySelector('[aria-label="Close the variables"]')
    closer.focus()
    closer.click()
    expect(view.root.hidden).toBe(true)
    expect(ctx.document.activeElement).toBe(tag)
  })

  it('keep their keys from the slides, and close on Escape', () => {
    const keys = []
    ctx.document.addEventListener('keydown', ({ key }) => keys.push(key))
    view.list.focus()
    press('ArrowRight')
    press('Escape')
    expect(keys).toEqual([])
    expect(view.root.hidden).toBe(true)
    expect(ctx.document.activeElement).toBe(tag)
  })
})

describe('selecting in a table', () => {
  const HOW = {
    places: [0, 1, 2], rows: ['0', '1', '2'], ends: ['0', '1', '2'], columns: ['"n"', '"t"'], order: '',
    forms: {
      'none one': '{table}[{columns}]', 'none some': '{table}[[{columns}]]',
      'one none': '{table}.loc[{rows}]', 'one one': '{table}.loc[{rows}, {columns}]', 'one some': '{table}.loc[{rows}, [{columns}]]',
      'some none': '{table}.loc[[{rows}]]', 'some one': '{table}.loc[[{rows}], {columns}]', 'some some': '{table}.loc[[{rows}], [{columns}]]',
      'range none': '{table}.loc[{rows}]', 'range one': '{table}.loc[{rows}, {columns}]', 'range some': '{table}.loc[{rows}, [{columns}]]',
    },
  }
  const table = (...names) => `<table><thead><tr><th></th>${names.map((each) => `<th>${each}</th>`).join('')}</tr></thead><tbody>${['1a', '2b', '3c'].map(([n, t], i) => `<tr><th>${i}</th><td>${n}</td><td>${t}</td></tr>`).join('')}</tbody></table>`
  const PART = { code: 'cars', type: 'DataFrame', size: '3 rows × 2 columns', rows: 3, columns: 2, width: 2, start: 0, count: 3, types: ['int64', 'str'], html: table('n', 't'), how: HOW }
  let ctx
  let engine
  let view
  let copied

  beforeEach(() => {
    copied = []
    ctx = loadBrowserScripts(['qpyodide-dialog.js', 'qpyodide-variables.js'], { bodyHtml: '<button id="tag">ex01</button>' })
    Object.defineProperty(ctx.navigator, 'clipboard', { value: { writeText: async (text) => { copied.push(text) } }, configurable: true })
    engine = { ...makeEngine(), copies: [], copyTable: async (opened) => { engine.copies.push(opened); return 'the values' } }
    const tag = ctx.document.getElementById('tag')
    view = new ctx.qpyodide.CellVariables(engine, { id: 'v1', envir: 'ex01', tag })
    tag.after(view.root)
    tag.click()
    engine.emit('variables', [{ name: 'cars', type: 'table', value: '', opens: 'table', envir: 'ex01' }])
    button('View cars').click()
    answer()
  })

  const $$ = (selector) => [...view.root.querySelectorAll(selector)]
  const button = (label) => view.root.querySelector(`button[aria-label="${label}"]`)
  const answer = (more = {}) => engine.emit('part', { view: view.id, envir: 'ex01', name: 'cars', path: [], part: { ...PART, ...more } })
  const line = () => view.root.querySelector('.qpyodide-variables-code')
  const code = () => button('Copy code')?.title.split('\n')[1]
  const about = () => line().firstChild.textContent
  const name = (column) => $$('.qpyodide-table-name')[column]
  const cell = (row, column) => $$('tbody tr')[row].querySelectorAll('td')[column]
  const label = (row) => $$('tbody tr')[row].querySelector('th')
  const marked = () => $$('tbody td.qpyodide-selected').map((each) => each.textContent).join('')
  const click = (node, options = {}) => node.dispatchEvent(new ctx.MouseEvent('click', { bubbles: true, ...options }))
  const point = (type, node, pointerType = 'mouse') => node.dispatchEvent(Object.assign(new ctx.MouseEvent(type, { bubbles: true, buttons: 1 }), { pointerType }))
  const settle = () => new Promise((resolve) => setTimeout(resolve))

  it('starts with a hint, and no code', () => {
    expect(line().hidden).toBe(false)
    expect(line().textContent).toBe('Select something to get its code')
    expect(marked()).toBe('')
  })

  it('a click on a name adds a column, and a second one takes it back', () => {
    click(name(1))
    expect(code()).toBe('cars["t"]')
    expect(marked()).toBe('abc')
    expect(name(1).getAttribute('aria-pressed')).toBe('true')
    click(name(0))
    expect(code()).toBe('cars[["n", "t"]]')
    click(name(1))
    expect(code()).toBe('cars["n"]')
    click(name(0))
    expect(code()).toBe(undefined)
    expect(marked()).toBe('')
  })

  it('rows work the same, and go together with columns', () => {
    click(label(0))
    click(label(2))
    expect(code()).toBe('cars.loc[[0, 2]]')
    expect(marked()).toBe('1a3c')
    click(name(1))
    expect(code()).toBe('cars.loc[[0, 2], "t"]')
    expect(marked()).toBe('ac')
    click(label(0))
    click(label(2))
    click(label(0))
    click(label(2), { shiftKey: true })
    expect(marked(), 'the Shift key adds all in between').toBe('abc')
  })

  it('a click on a value takes only that, and a second one takes it back', () => {
    click(name(0))
    click(cell(1, 1))
    expect(code()).toBe('cars.loc[1, "t"]')
    expect(marked()).toBe('b')
    expect(name(0).getAttribute('aria-pressed')).toBe('false')
    click(cell(1, 1))
    expect(code()).toBe(undefined)
  })

  it('says how much is selected, and leaves the code to the buttons', () => {
    click(name(1))
    expect(about()).toBe('1 column')
    click(label(0))
    click(label(2))
    expect(about()).toBe('2 rows, 1 column')
    click(cell(1, 1))
    expect(about()).toBe('1 value')
    click(cell(0, 0), { shiftKey: true })
    expect(about()).toBe('4 values')
    expect(line().textContent).toBe('4 valuesCopy code')
  })

  it('selects several values with the Shift key, or by dragging', () => {
    click(cell(1, 1))
    click(cell(0, 0), { shiftKey: true })
    expect(code()).toBe('cars.loc[0:1, ["n", "t"]]')
    expect(marked()).toBe('1a2b')
    point('pointerdown', cell(1, 0))
    point('pointerover', cell(2, 0))
    point('pointerover', cell(2, 1))
    click(cell(2, 1))
    expect(marked(), 'the click that ends it does nothing').toBe('2b3c')
    point('pointerdown', cell(0, 0), 'touch')
    point('pointerover', cell(1, 0), 'touch')
    expect(marked(), 'a finger scrolls').toBe('2b3c')
  })

  it('stays selected as cells run, unless the column has changed', () => {
    click(name(1))
    answer()
    expect(marked()).toBe('abc')
    answer({ html: table('n', 'other') })
    expect(marked()).toBe('')
  })

  it('copies the values, or only the selected ones', async () => {
    button('Copy values').click()
    await settle()
    expect(copied).toEqual(['the values'])
    expect(engine.copies.at(-1)).toMatchObject({ name: 'cars', path: [], copied: { rows: [], columns: [] } })
    click(label(2))
    click(name(1))
    button('Copy values').click()
    expect(engine.copies.at(-1)).toMatchObject({ copied: { rows: [2], columns: [1] } })
  })

  it('offers the code to copy, and to add to the cell', async () => {
    const buttons = () => [...line().querySelectorAll('button')].map((each) => each.textContent)
    click(name(1))
    expect(buttons(), 'with no cell to add it to').toEqual(['Copy code'])
    const added = []
    view.adder = () => ({ add: (text) => added.push(text) })
    click(label(0))
    expect(buttons()).toEqual(['Code', 'Copy code'])
    line().querySelectorAll('button')[0].click()
    expect(added).toEqual([code()])
    button('Copy code').click()
    await settle()
    expect(copied).toEqual([code()])
  })

  it('offers the code for the order it is in', () => {
    click(button('Sort by t'))
    expect(engine.parts.at(-1).sort).toEqual({ column: 1, name: 't', down: false })
    answer({ how: { ...HOW, order: 'cars.sort_values("t")' } })
    expect(code()).toBe('cars.sort_values("t")')
    expect(about()).toBe('Sorted by t')
    click(name(0))
    expect(code()).toBe('cars.sort_values("t")["n"]')
  })

  it('offers the code for an item that does not open', () => {
    button('Back to the variables').click()
    engine.emit('variables', [{ name: 'fit', type: 'list', value: '', opens: 'items', envir: 'ex01' }])
    button('View fit').click()
    engine.emit('part', { view: view.id, envir: 'ex01', name: 'fit', path: [], part: { code: 'fit', type: 'list', size: '2 items', rows: 2, start: 0, count: 2, items: [{ ...int('a', 1), code: 'the first' }, { ...int('b', 2), code: 'the second' }] } })
    expect(line().hidden).toBe(true)
    click($$('tbody tr')[1])
    expect(code()).toBe('the second')
    expect(about()).toBe('b')
    click($$('tbody tr')[0])
    expect(code()).toBe('the first')
    click($$('tbody tr')[0])
    expect(line().hidden).toBe(true)
  })
})
