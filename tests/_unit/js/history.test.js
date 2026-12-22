import { describe, it, expect, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const PAGE = '<div id="quarto-content"><main id="quarto-document-content"><p>doc</p></main></div>'

const load = (bodyHtml = PAGE, globals = {}) => loadBrowserScripts(['qpyodide-history.js'], { bodyHtml, globals })

describe('python history', () => {
  it('history formats entries', () => {
    const ctx = load()
    const h = ctx.qpyodide.history
    const date = new Date(2026, 11, 17, 9, 5, 3)
    h.log('cell-1', 'x = 1', date)
    h.log('cell-2', 'print(x)', date)
    expect(h.entries).toHaveLength(2)
    expect(h.format()).toBe(
      `# Ran cell-1 at ${date.toLocaleString()}\nx = 1\n\n# Ran cell-2 at ${date.toLocaleString()}\nprint(x)`,
    )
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

  it('mountLinks adds both links to a new margin sidebar', () => {
    const ctx = load()
    ctx.qpyodide.history.mountLinks({ onRestart: () => {} })
    const sidebar = ctx.document.getElementById('quarto-margin-sidebar')
    expect(sidebar).not.toBe(null)
    expect(sidebar.nextElementSibling.id).toBe('quarto-document-content')
    const links = sidebar.querySelector('.quarto-code-links')
    expect(links.querySelector('h2').textContent).toBe('Python')
    expect(ctx.document.getElementById('qpyodide-history-link').textContent.trim()).toBe('View Python history')
    expect(ctx.document.getElementById('qpyodide-restart-link').textContent.trim()).toBe('Restart Python')
  })

  // `page-layout: full` runs the text under the right margin when Quarto has
  // nothing to put there.
  it('mountLinks makes room for the links on a full-width page', () => {
    const ctx = load(PAGE.replace('<main ', '<main class="content column-page" '))
    ctx.qpyodide.history.mountLinks({ onRestart: () => {} })
    expect(ctx.document.querySelector('main').className).toBe('content column-page-left')
  })

  it('mountLinks reuses an existing margin sidebar', () => {
    const ctx = load('<div id="quarto-margin-sidebar"><nav id="TOC"></nav></div><main id="quarto-document-content"></main>')
    ctx.qpyodide.history.mountLinks({ onRestart: () => {} })
    expect(ctx.document.querySelectorAll('#quarto-margin-sidebar')).toHaveLength(1)
    expect(ctx.document.querySelector('#quarto-margin-sidebar #TOC')).not.toBe(null)
    expect(ctx.document.querySelector('#quarto-margin-sidebar #qpyodide-history-link')).not.toBe(null)
  })

  it('the restart link calls onRestart', () => {
    const ctx = load()
    let restarts = 0
    ctx.qpyodide.history.mountLinks({ onRestart: () => { restarts += 1 } })
    ctx.document.getElementById('qpyodide-restart-link').click()
    expect(restarts).toBe(1)
  })

  it('the history link opens the dialog', () => {
    const ctx = load()
    ctx.qpyodide.history.mountLinks({ onRestart: () => {} })
    ctx.document.getElementById('qpyodide-history-link').click()
    expect(ctx.document.getElementById('qpyodide-history-dialog').open).toBe(true)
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
    expect(dialog.querySelector('button').disabled).toBe(true)
    expect(dialog.querySelector('[tabindex]')).toBe(null)
    const buttons = [...dialog.querySelectorAll('button')].map((b) => b.textContent.trim())
    expect(buttons).toEqual(['Download .py', 'Close'])

    dialog.querySelectorAll('button')[1].click()
    expect(dialog.open).toBe(false)

    h.log('cell-1', 'x = 1')
    h.openDialog()
    expect(ctx.document.querySelectorAll('#qpyodide-history-dialog')).toHaveLength(1)
    expect(dialog.querySelector('pre').textContent).toBe('x = 1')
    expect(dialog.querySelector('button').disabled).toBe(false)
    expect(dialog.querySelector('[tabindex]').className).toBe('qpyodide-history-list')
    expect(dialog.querySelector('[autofocus]').textContent).toBe('Close')
    expect(dialog.textContent).not.toContain('No code has been run yet.')
  })

  it('the dialog shows each run with its cell and time, oldest first', () => {
    const ctx = load()
    const h = ctx.qpyodide.history
    const date = new Date(2026, 11, 17, 9, 5, 3)
    h.log('cell-1', 'x = 1', date)
    h.log('cell-2', 'print("<b>")', date)
    const runs = [...h.openDialog().querySelectorAll('.qpyodide-history-run')]
    expect(runs.map((run) => run.querySelector('.qpyodide-history-label').textContent)).toEqual(['cell-1', 'cell-2'])
    expect(runs[0].querySelector('time').textContent).toBe(date.toLocaleTimeString())
    expect(runs[0].querySelector('time').title).toBe(date.toLocaleString())
    expect(runs[1].querySelector('pre').textContent).toBe('print("<b>")')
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

  it('the dialog keeps plain code when the editor cannot load', async () => {
    const ctx = load(PAGE, { qpyodide: { loadMonaco: () => Promise.reject(new Error('offline')) } })
    ctx.qpyodide.history.log('cell-1', 'x = 1')
    const pre = ctx.qpyodide.history.openDialog().querySelector('pre')
    await new Promise((resolve) => setTimeout(resolve))
    expect(pre.textContent).toBe('x = 1')
  })

  it('in revealjs, adds both items to the tools menu once Reveal is ready', () => {
    const ready = []
    const ctx = load(
      '<div class="reveal"><div class="slides"></div></div>' +
        '<div data-panel="Custom0"><ul class="slide-menu-items"><li class="slide-tool-item" data-item="0"><a>Tool</a></li></ul></div>',
      { Reveal: { isReady: () => false, on: (event, handler) => ready.push([event, handler]) } },
    )
    ctx.qpyodide.history.mountLinks({ onRestart: () => {} })
    expect(ctx.document.querySelectorAll('.slide-menu-items li')).toHaveLength(1)
    expect(ready.map(([event]) => event)).toEqual(['ready'])
    ready[0][1]()
    const items = [...ctx.document.querySelectorAll('.slide-menu-items li')]
    expect(items.map((li) => li.dataset.item)).toEqual(['0', '1', '2'])
    expect(items[1].querySelector('#qpyodide-history-link').textContent.trim()).toBe('View Python history')
    expect(items[2].querySelector('#qpyodide-restart-link').textContent.trim()).toBe('Restart Python')
    expect(ctx.document.getElementById('quarto-margin-sidebar')).toBe(null)
  })

  it('in revealjs without a tools menu, skips silently', () => {
    const ctx = load('<div class="reveal"><div class="slides"></div></div>', {
      Reveal: { isReady: () => true, on: () => {} },
    })
    expect(() => ctx.qpyodide.history.mountLinks({ onRestart: () => {} })).not.toThrow()
    expect(ctx.document.getElementById('qpyodide-history-link')).toBe(null)
  })
})
