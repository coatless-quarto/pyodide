import { describe, it, expect, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const PAGE = '<div id="quarto-content"><main id="quarto-document-content"><p>doc</p></main></div>'

const load = (bodyHtml = PAGE, globals = {}) => loadBrowserScripts(['qpyodide-output.js', 'qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-cells.js'], { bodyHtml, globals })

describe('python history', () => {
  it('history formats entries', () => {
    const ctx = load()
    const h = ctx.qpyodide.history
    const date = new Date(2026, 11, 17, 9, 5, 3)
    const at = date.toLocaleString()
    h.log('data', 'x = 1', { date, context: 'setup' })
    h.finish(h.log('unnamed-chunk-2', 'print(x)', { date, number: 1 }), { elapsedMs: 5 })
    h.finish(h.log('unnamed-chunk-3', '1 / 0', { date, number: 2 }), { error: {}, elapsedMs: 5 })
    h.restarted(date)
    h.finish(h.log('unnamed-chunk-2', 'print(x)', { date, number: 1 }), { stopped: true })
    // Editors such as VS Code and Spyder show each part after "# %%" as a cell.
    expect(h.format()).toBe([
      `# %% Setup: data, ${at}\nx = 1`,
      `# %% Run 1: cell 2, ${at}\nprint(x)`,
      `# %% Run 2: cell 3, ${at}, ended with an error\n1 / 0`,
      `# %% Python restarted, ${at}`,
      `# %% Run 1: cell 2, ${at}, stopped\nprint(x)\n`,
    ].join('\n\n'))
  })

  it('says that the code of a cell is hidden, and has it nowhere', () => {
    const ctx = load()
    const h = ctx.qpyodide.history
    const date = new Date(2026, 11, 17, 9, 5, 3)
    h.finish(h.log('data', 'secret = 1', { date, number: 1, hidden: true }), { elapsedMs: 5 })
    expect(h.format()).toBe(`# %% Run 1: data, ${date.toLocaleString()}\n# The code of this cell is hidden.\n`)
    expect(JSON.stringify(h.entries)).not.toContain('secret')
    const dialog = h.openDialog()
    expect(dialog.querySelector('pre')).toBe(null)
    expect(dialog.querySelector('.qpyodide-button-copy')).toBe(null)
    expect(dialog.querySelector('.qpyodide-history-hidden').textContent).toBe('The code of this cell is hidden.')
    expect(dialog.querySelector('.qpyodide-cell-status').textContent).toBe('Done in 5 ms')
  })

  it('fileName sanitises the title', () => {
    const ctx = load()
    expect(ctx.qpyodide.history.fileName('My page: 1?', new Date(2026, 11, 17, 9, 5, 3)))
      .toBe('python-history-My-page--1--2026-12-17-09-05-03.py')
  })

  it('download saves the history as a .py file', () => {
    const ctx = load()
    const blobs = []
    ctx.URL.createObjectURL = (blob) => {
      blobs.push(blob)
      return 'blob:history'
    }
    ctx.URL.revokeObjectURL = () => {}
    const clicked = []
    ctx.HTMLAnchorElement.prototype.click = function () {
      clicked.push([this.download, this.getAttribute('href')])
    }
    ctx.document.title = 'Demo'
    ctx.qpyodide.history.log('cell-1', 'x = 1')
    ctx.qpyodide.history.download()
    expect(clicked).toHaveLength(1)
    expect(clicked[0][0]).toMatch(/^python-history-Demo-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.py$/)
    expect(clicked[0][1]).toBe('blob:history')
    expect(blobs[0].type).toBe('text/x-python')
  })

  it('the dialog shows the empty copy, then entries', () => {
    const ctx = load()
    const h = ctx.qpyodide.history
    h.openDialog()
    const dialog = ctx.document.getElementById('qpyodide-history-dialog')
    expect(dialog.tagName).toBe('DIALOG')
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('h2').textContent).toBe('Python history')
    expect(dialog.textContent).toContain('No code has been run yet.')
    expect(dialog.querySelector('pre')).toBe(null)
    expect(dialog.querySelector('[tabindex]')).toBe(null)
    const buttons = () => [...dialog.querySelectorAll('header')[0].querySelectorAll('button')].map((b) => b.textContent.trim() || b.getAttribute('aria-label'))
    expect(buttons(), 'nothing to download').toEqual(['Close'])
    expect(dialog.querySelector('h2 small')).toBe(null)

    dialog.querySelector('button').click()
    expect(dialog.open).toBe(false)

    h.log('cell-1', 'x = 1')
    h.openDialog()
    expect(ctx.document.querySelectorAll('#qpyodide-history-dialog')).toHaveLength(1)
    expect(dialog.querySelector('pre').textContent).toBe('x = 1')
    expect(buttons(), 'next to the title').toEqual(['Download .py', 'Close'])
    expect(dialog.querySelector('[tabindex]').className).toBe('qpyodide-history-list')
    expect(dialog.querySelector('[autofocus]').getAttribute('aria-label')).toBe('Close')
    expect(dialog.textContent).not.toContain('No code has been run yet.')
  })

  const text = (node, selector) => [...node.querySelectorAll(selector)].map((each) => each.textContent.trim())

  it('the dialog shows each run with its number, cell and time, oldest first', () => {
    const ctx = load()
    const h = ctx.qpyodide.history
    const date = new Date(2026, 11, 17, 9, 5, 3)
    h.log('data', 'x = 1', { date, context: 'setup' })
    h.log('unnamed-chunk-2', 'print("<b>")', { date, number: 1 })
    const dialog = h.openDialog()
    expect(text(dialog, '.qpyodide-run-number')).toEqual(['Setup', 'Run [1]'])
    expect(text(dialog, '.qpyodide-history-label')).toEqual(['data', 'cell 2'])
    const time = dialog.querySelector('time')
    expect([time.textContent, time.title]).toEqual([date.toLocaleTimeString(), date.toLocaleString()])
    expect(dialog.querySelectorAll('pre')[1].textContent).toBe('print("<b>")')
    expect(dialog.querySelector('h2 small').textContent).toBe('2 runs')
  })

  it('puts the code of a run back into its cell', () => {
    const ctx = load()
    const { history: h } = ctx.qpyodide
    const replaced = []
    const cell = (id, takesCode) => {
      const element = Object.assign(ctx.document.createElement('div'), { id })
      ctx.document.body.append(element)
      return { label: id, element, takesCode, replaceCode: (code) => replaced.push([id, code]) }
    }
    ctx.qpyodide.page = { cells: [cell('one', true), cell('read-only', false)] }
    h.log('one', 'x = 1', { number: 1, target: 'one' })
    // One line of a cell isn't all of it.
    h.log('one', 'x', { number: 2, target: 'one', part: true })
    h.log('one', 'secret', { number: 3, target: 'one', hidden: true })
    h.log('read-only', '1', { number: 1, target: 'read-only' })
    h.log('data', 'z = 0', { context: 'setup' })
    const dialog = h.openDialog()
    const buttons = [...dialog.querySelectorAll('.qpyodide-button-reuse')]
    expect(buttons.map((button) => [button.textContent, button.title, button.closest('section').querySelector('pre').textContent]))
      .toEqual([['Reuse', 'Put this code back into “one”', 'x = 1']])
    buttons[0].click()
    expect([dialog.hasAttribute('open'), replaced]).toEqual([false, [['one', 'x = 1']]])
  })

  it('the dialog says how each run went, also for one that ends or starts while it is open', () => {
    const h = load().qpyodide.history
    const add = (result) => {
      const entry = h.log('demo', '1', { number: h.entries.length + 1 })
      if (result) h.finish(entry, result)
      return entry
    }
    add({ elapsedMs: 1500 })
    add({ error: {}, elapsedMs: 5 })
    add({ stopped: true, error: {}, elapsedMs: 5 })
    const running = add()
    const dialog = h.openDialog()
    const states = () => text(dialog, '.qpyodide-cell-status')
    expect(states()).toEqual(['Done in 1.5 s', 'Error', 'Stopped', 'Running'])
    expect(dialog.querySelectorAll('.qpyodide-history-run')[1].dataset.phase).toBe('error')
    h.finish(running, { elapsedMs: 20 })
    add()
    expect(states()).toEqual(['Done in 1.5 s', 'Error', 'Stopped', 'Done in 20 ms', 'Running'])
    expect(dialog.querySelector('h2 small').textContent).toBe('5 runs')
  })

  it('the dialog marks where Python restarted, since numbers start again there', () => {
    const h = load().qpyodide.history
    h.restarted()
    expect(h.entries, 'nothing ran before it').toHaveLength(0)
    h.log('demo', '1', { number: 1 })
    h.restarted()
    h.restarted()
    h.log('demo', '1', { number: 1 })
    const dialog = h.openDialog()
    expect([...dialog.querySelector('.qpyodide-history-list').children].map((each) => each.className))
      .toEqual(['qpyodide-history-run', 'qpyodide-history-restart', 'qpyodide-history-run'])
    expect(dialog.querySelector('.qpyodide-history-restart').textContent).toMatch(/^Python restarted/)
    expect(dialog.querySelector('h2 small').textContent).toBe('2 runs')
  })

  it('the name of a run leads to its cell and closes the dialog', () => {
    const h = load('<div id="cell-area"></div>').qpyodide.history
    h.log('demo', '1', { number: 1, target: 'cell-area' })
    h.log('quiet', '1', { context: 'setup' })
    const dialog = h.openDialog()
    const [link, ...others] = dialog.querySelectorAll('.qpyodide-history-label a')
    expect(others).toHaveLength(0)
    expect(link.getAttribute('href')).toBe('#cell-area')
    link.click()
    expect(dialog.open).toBe(false)
  })

  it('each run has a button that copies its code', async () => {
    const ctx = load()
    const copied = []
    Object.defineProperty(ctx.navigator, 'clipboard', { configurable: true, value: { writeText: async (code) => { copied.push(code) } } })
    ctx.qpyodide.history.log('demo', 'x = 1\ny = 2', { number: 1 })
    const button = ctx.qpyodide.history.openDialog().querySelector('.qpyodide-button-copy')
    expect(button.getAttribute('aria-label')).toBe('Copy the code of run 1')
    button.click()
    expect(copied).toEqual(['x = 1\ny = 2'])
    await vi.waitFor(() => expect(button.querySelector('[data-icon=check]')).not.toBe(null))
  })

  it('the dialog colours code with the editor\'s tokenizer and keeps the text exact', async () => {
    const code = 'x = "a  b" # hi\n\ny = 1'
    const token = (offset, type) => ({ offset, type, language: 'python' })
    const monaco = {
      editor: {
        colorize: async () => '',
        tokenize: () => [
          [token(0, 'identifier.python'), token(1, 'white.python'), token(4, 'string.escape.python'), token(10, 'white.python'), token(11, 'comment.python')],
          [],
          [token(0, 'identifier.python'), token(4, 'number.python')],
        ],
      },
    }
    const ctx = load(PAGE, { qpyodide: { loadMonaco: async () => monaco } })
    ctx.qpyodide.history.log('cell-1', code)
    const pre = ctx.qpyodide.history.openDialog().querySelector('pre')
    expect(pre.textContent).toBe(code)
    await vi.waitFor(() => expect(pre.querySelector('span')).not.toBe(null))
    expect([...pre.querySelectorAll('span')].map((span) => [span.className, span.textContent])).toEqual([
      ['qpyodide-code-string', '"a  b"'],
      ['qpyodide-code-comment', '# hi'],
      ['qpyodide-code-number', '1'],
    ])
    expect(pre.textContent).toBe(code)
  })

  it('the dialog shows on which sides long code goes on', () => {
    const ctx = load()
    ctx.qpyodide.history.log('cell-1', 'x = 1')
    const code = ctx.qpyodide.history.openDialog().querySelector('pre')
    Object.defineProperties(code, { scrollWidth: { value: 500 }, clientWidth: { value: 300 } })
    const scrollTo = (left) => {
      code.scrollLeft = left
      code.dispatchEvent(new ctx.Event('scroll'))
      return ['qpyodide-more-left', 'qpyodide-more-right'].filter((name) => code.classList.contains(name))
    }
    expect(scrollTo(0)).toEqual(['qpyodide-more-right'])
    expect(code.tabIndex, 'for the keyboard').toBe(0)
    expect(scrollTo(100)).toEqual(['qpyodide-more-left', 'qpyodide-more-right'])
    expect(scrollTo(200)).toEqual(['qpyodide-more-left'])
  })

  it('the dialog keeps plain code when the editor cannot load', async () => {
    const ctx = load(PAGE, { qpyodide: { loadMonaco: () => Promise.reject(new Error('offline')) } })
    ctx.qpyodide.history.log('cell-1', 'x = 1')
    const pre = ctx.qpyodide.history.openDialog().querySelector('pre')
    await new Promise((resolve) => setTimeout(resolve))
    expect(pre.textContent).toBe('x = 1')
  })
})
