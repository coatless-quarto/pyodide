import { describe, it, expect, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const SCRIPTS = ['qpyodide-output.js', 'qpyodide-plots.js', 'qpyodide-theme.js', 'qpyodide-editor.js', 'qpyodide-status.js', 'qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-variables.js', 'qpyodide-panel.js', 'qpyodide-expanded-view.js', 'qpyodide-cells.js', 'qpyodide-startup.js']

const PAGE = `
  <header id="title-block-header"></header>
  <main id="quarto-document-content">
    <section id="data"><h2>Look at the data</h2><p id="text">Text</p><div id="qpyodide-insertion-location-1"></div></section>
    <section id="fit"><h2>Fit a model</h2><div id="qpyodide-insertion-location-2"></div>
      <div class="tab-content"><div class="tab-pane"><div id="qpyodide-insertion-location-3"></div></div></div></section>
    <section id="plot"><h2>Plot it</h2><div id="qpyodide-insertion-location-4"></div></section>
  </main>`

const cell = (id, options = {}) => ({ id, code: `x${id} = ${id}`, options: { context: 'interactive', autorun: 'false', 'read-only': 'false', label: `unnamed-chunk-${id}`, ...options } })

/** Python that has started, and runs code until the test says that it is done */
class FakeEngine {
  constructor() { Object.assign(this, { listeners: {}, state: 'ready', active: false, canInterrupt: true, runs: [], start: vi.fn(), restart: vi.fn(), requestVariables: vi.fn() }) }
  on(event, handler) { (this.listeners[event] ||= []).push(handler); return this }
  emit(event, ...news) { for (const handler of this.listeners[event] ?? []) handler(...news) }
  run(code, options, handlers) {
    const run = { handlers, id: Number(code.match(/\d/)), stop: vi.fn(() => { run.isStopped = true; run.end({ ok: false, stopped: true }) }) }
    run.done = new Promise((resolve) => { run.end = (news) => { const result = { ok: true, error: null, stopped: false, elapsedMs: 5, ...news }; handlers.onDone?.(result); resolve(result) } })
    this.runs.push(run)
    if (this.play) this.line = Promise.resolve(this.line).then(() => this.follow(run))
    return run
  }
  follow(run) {
    if (run.isStopped) return
    const error = this.play(run.id)
    run.began = true
    run.handlers.onStart?.()
    run.end({ ok: !error, error })
  }
}
const CELLS = [cell(1), cell(2, { envir: 'fit' }), cell(3), cell(4)]

describe('the expanded view', () => {
  let ctx
  let engine
  let editors
  const $ = (selector) => ctx.document.querySelector(selector)
  const $$ = (selector) => [...ctx.document.querySelectorAll(selector)]
  const area = (id) => $(`#qpyodide-interactive-area-${id}`)
  const view = () => $('.qpyodide-expanded')
  const expand = (id) => area(id).querySelector('.qpyodide-button-expand').click()
  const press = (name) => $$('.qpyodide-expanded button').find((button) => (button.getAttribute('aria-label') ?? button.textContent.trim()) === name).click()
  const key = (target, name) => target.dispatchEvent(new ctx.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
  const closed = () => view().dataset.closed
  const ran = () => engine.runs.filter((run) => run.began).map((run) => run.id)
  /** Have every run end by itself, with an error for the cell `failing` */
  const play = (failing) => { engine.play = (id) => (id === failing ? 'NameError' : null) }
  const type = (id, code) => editors.get(id).type(code)
  const start = (id) => {
    ctx.qpyodide.page.cells[id - 1].run()
    engine.runs.at(-1).handlers.onStart?.()
  }
  const finish = async () => {
    engine.runs.at(-1).end()
    await engine.runs.at(-1).done
  }

  /** The page on a screen that is `width` pixels wide */
  const load = async ({ width = 1200, body = PAGE, cells = CELLS, scripts = SCRIPTS } = {}) => {
    engine = new FakeEngine()
    editors = new Map()
    ctx = loadBrowserScripts(scripts, { bodyHtml: body, globals: { innerWidth: width, scrollTo: vi.fn(), matchMedia: (query) => ({ matches: width <= Number(query.match(/max-width: ([\d.]+)rem/)?.[1] ?? 0) * 16, addEventListener() {} }) } })
    // jsdom has no popovers.
    ctx.HTMLElement.prototype.showPopover = function () { this.dataset.onTop = '' }
    ctx.HTMLElement.prototype.hidePopover = function () { delete this.dataset.onTop }
    ctx.HTMLElement.prototype.scrollIntoView = vi.fn()
    ctx.qpyodide.createEditor = async (area, { code, onChange }) => {
      const editor = { sizes: [], updateOptions: ({ fontSize }) => editor.sizes.push(fontSize), layout() {}, getValue: () => code }
      editor.type = (text) => {
        code = text
        onChange(text)
      }
      editors.set(Number(area.id.split('-').at(-1)), editor)
      return editor
    }
    const page = ctx.qpyodide.startup({ indexURL: 'https://cdn.test/', cells }, { doc: ctx.document, createEngine: () => engine })
    page.panel.delay = 0
    await Promise.all(page.cells.map((each) => each.ensureEditor?.()))
    engine.emit('ready', { pythonVersion: '3.14.2', failedPackages: [] }, { restarted: false })
    await new Promise((resolve) => setTimeout(resolve))
  }

  it('has a button in every cell, after the others', async () => {
    await load()
    for (const id of [1, 2, 3, 4]) expect(area(id).querySelector('.qpyodide-editor-toolbar-right-buttons').lastChild.getAttribute('aria-label')).toBe('Expand')
  })

  it('has no button if the author turned it off, or the browser is too old', async () => {
    await load({ scripts: SCRIPTS.filter((name) => name !== 'qpyodide-expanded-view.js') })
    expect($('.qpyodide-button-expand')).toBe(null)
    expect($$('.qpyodide-button-copy')).toHaveLength(4)
  })

  it('puts the code on the left, and leaves the output where it is', async () => {
    await load()
    const output = $('#qpyodide-output-1')
    const home = output.parentElement
    expand(1)
    expect(view()).toBe(area(1))
    expect(view().dataset.onTop).toBe('')
    expect($('.qpyodide-view-code').contains($('#qpyodide-editor-1'))).toBe(true)
    expect($('.qpyodide-view-code').contains($('#qpyodide-button-run-1'))).toBe(true)
    // Widgets start again when they move.
    expect(output.parentElement).toBe(home)
    expect(output.previousElementSibling.className).toBe('qpyodide-view-empty')
    expect([view().getAttribute('role'), view().getAttribute('aria-modal'), view().getAttribute('aria-label')]).toEqual(['dialog', 'true', 'Look at the data'])
  })

  it('leaves the cell as it was', async () => {
    await load()
    for (const id of [1, 2]) {
      const before = area(id).outerHTML
      expand(id)
      expect(area(id).outerHTML).not.toBe(before)
      press('Back to the page')
      expect(view()).toBe(null)
      expect(area(id).outerHTML).toBe(before)
      expect(ctx.document.activeElement).toBe(area(id).querySelector('.qpyodide-button-expand'))
    }
  })

  it('takes away the buttons for what it has itself, also from the menu of an exercise', async () => {
    await load()
    const hidden = () => ['envir', 'expand', 'copy'].map((kind) => area(2).querySelector(`.qpyodide-button-${kind}`).hidden)
    expect(hidden()).toEqual([false, false, false])
    expand(2)
    expect(hidden()).toEqual([true, true, false])
    press('Back to the page')
    expect(hidden()).toEqual([false, false, false])
  })

  it('has no sections, which decks take for slides', async () => {
    await load()
    expand(1)
    expect(area(1).querySelectorAll('section')).toHaveLength(0)
    expect($$('.qpyodide-expanded [role=region]').map((part) => part.getAttribute('aria-label'))).toEqual(['Cells', 'Code', 'Variables'])
  })

  it('gives the code a size to read, and takes it back', async () => {
    await load()
    const editor = editors.get(1)
    expand(1)
    expect(editor.sizes).toHaveLength(1)
    press('Back to the page')
    expect(editor.sizes).toEqual([expect.any(Number), ctx.qpyodide.scaledFontSize($('#qpyodide-editor-1'))])
  })

  it('keeps everything else out of reach', async () => {
    await load()
    const inert = () => $$('body *').filter((node) => node.inert).map((node) => node.id || node.className || node.tagName)
    expand(1)
    expect(inert()).toEqual(expect.arrayContaining(['title-block-header', 'text', 'fit', 'plot']))
    expect(view().closest('[inert]')).toBe(null)
    press('Next cell: Fit a model')
    expect(inert()).toEqual(expect.arrayContaining(['data', 'plot']))
    expect(inert()).not.toContain('fit')
    press('Back to the page')
    expect(inert()).toEqual([])
  })

  it('goes on to the cells that can show', async () => {
    await load()
    expand(1)
    const place = () => [$('.qpyodide-view-place').textContent, $('.qpyodide-view-name').textContent]
    // The third is in a tab that doesn't show.
    expect(place()).toEqual(['1 of 3', 'Look at the data'])
    expect($('.qpyodide-view-back').getAttribute('aria-disabled')).toBe('true')
    press('Next cell: Fit a model')
    expect(view()).toBe(area(2))
    expect(ctx.document.activeElement).toBe($('.qpyodide-view-forth'))
    press('Next cell: Plot it')
    expect(view()).toBe(area(4))
    expect(place()).toEqual(['3 of 3', 'Plot it'])
    $('.qpyodide-view-forth').click()
    expect(view()).toBe(area(4))
    press('Previous cell: Fit a model')
    expect(view()).toBe(area(2))
  })

  it('has no arrows on a page with one cell', async () => {
    await load({ cells: [cell(1)] })
    expand(1)
    expect($('.qpyodide-view-steps').hidden).toBe(true)
  })

  it('opens and closes its parts, but always shows the code or the output', async () => {
    await load()
    expand(1)
    expect(closed()).toBe('')
    press('Variables')
    expect(closed()).toBe('variables')
    press('Code')
    expect(closed()).toBe('code variables')
    press('Output')
    expect(closed()).toBe('variables output')
    // What is open stays open for the next cell.
    press('Next cell: Fit a model')
    expect(closed()).toBe('variables output')
    expect($$('.qpyodide-view-fold').map((fold) => fold.getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false', 'false'])
    press('Variables')
    expect(closed()).toBe('output')
    expect($('.qpyodide-view-variables .qpyodide-cell-variables').hidden).toBe(false)
    press('Variables')
    expect(closed()).toBe('variables output')
  })

  it('closes the list of variables at Esc', async () => {
    await load()
    expand(1)
    const list = $('.qpyodide-view-variables .qpyodide-variables-list')
    list.focus()
    key(list, 'Escape')
    expect(closed()).toBe('variables')
    expect(ctx.document.activeElement).toBe($('.qpyodide-view-head-variables .qpyodide-view-fold'))
    expect(view()).toBe(area(1))
  })

  it('starts without the list and the variables on narrower screens', async () => {
    await load({ width: 800 })
    expand(1)
    expect(closed()).toBe('cells variables')
  })

  it('shows the output again once the code runs', async () => {
    await load()
    expand(1)
    press('Output')
    expect(closed()).toBe('output')
    ctx.qpyodide.page.cells[0].run()
    engine.runs[0].handlers.onStart?.()
    expect(closed()).toBe('')
  })

  it('lists the variables that the cell uses', async () => {
    await load()
    expand(1)
    const refresh = (id, variables) => engine.emit('variables', variables)
    const x = { envir: '', name: 'x', type: 'int', value: '1', opens: false }
    const y = { ...x, envir: 'fit', name: 'y' }
    refresh(1, [x, y])
    const names = () => $$('.qpyodide-view-variables tbody tr').map((row) => row.cells[0].textContent.trim())
    expect(names()).toEqual(['x'])
    expect($('.qpyodide-view-variables .qpyodide-variables-envir')).toBe(null)
    press('Next cell: Fit a model')
    refresh(2, [x, y])
    expect(names()).toEqual(['y'])
    expect($('.qpyodide-view-variables').textContent).toContain('In fit')
  })

  it('has Stop in place of Restart while something runs', async () => {
    await load()
    expand(1)
    const shown = () => $$('.qpyodide-view-session button').filter((button) => !button.hidden).map((button) => button.textContent.trim())
    expect(shown()).toEqual(['History', 'Restart'])
    press('Restart')
    expect(engine.restart).toHaveBeenCalled()
    $('.qpyodide-view-restart').focus()
    ctx.qpyodide.page.cells[3].run()
    engine.runs[0].handlers.onStart?.()
    expect(shown()).toEqual(['History', 'Stop'])
    expect(ctx.document.activeElement).toBe($('.qpyodide-view-stop'))
    press('Stop')
    expect(engine.runs[0].stop).toHaveBeenCalled()
    engine.runs[0].end()
    await engine.runs[0].done
    expect(shown()).toEqual(['History', 'Restart'])
  })

  it('leaves the editor at Esc, and then the view', async () => {
    await load()
    $('#qpyodide-editor-1').innerHTML = '<div class="monaco-editor"><textarea></textarea><div class="suggest-widget visible"></div></div>'
    const passed = vi.fn()
    ctx.document.addEventListener('keydown', passed)
    expand(1)
    const code = $('#qpyodide-editor-1 textarea')
    code.focus()
    key(code, 'Escape')
    expect(ctx.document.activeElement).toBe(code)
    $('.suggest-widget').classList.remove('visible')
    key(code, 'Escape')
    expect(ctx.document.activeElement).toBe($('#qpyodide-button-run-1'))
    key(ctx.document.activeElement, 'Escape')
    expect(view()).toBe(null)
    // Slides would turn at some keys.
    expect(passed).not.toHaveBeenCalled()
  })

  it('opens with only the output from a button on a plot, and goes back to it', async () => {
    await load()
    const [enlarge] = ctx.qpyodide.enlargeButton()
    $('#qpyodide-output-1').append(enlarge)
    enlarge.focus()
    enlarge.click()
    expect([view(), closed().split(' ').slice(0, 2)]).toEqual([area(1), ['cells', 'code']])
    // There may be other plots and text above it.
    await vi.waitFor(() => expect(ctx.HTMLElement.prototype.scrollIntoView.mock.contexts).toContain(enlarge.parentElement))
    key(area(1), 'Escape')
    expect(ctx.document.activeElement).toBe(enlarge)
    expand(1)
    expect(closed(), 'the list is back for the cell').toBe('')
  })

  it('goes back to where the page was, or to the cell that is open by now with the text above it', async () => {
    await load()
    Object.assign(ctx, { innerHeight: 800, scrollY: 120, scrollX: 0 })
    const leave = () => {
      key(ctx.document.activeElement, 'Escape')
      return ctx.scrollTo.mock.lastCall[0].top
    }
    expand(1)
    expect(leave()).toBe(120)
    const leaveOther = (height) => {
      area(2).getBoundingClientRect = () => ({ top: 2000, height })
      expand(1)
      press('Next cell: Fit a model')
      expect(view()).toBe(area(2))
      return leave()
    }
    expect(leaveOther(200), 'in the middle').toBe(120 + 2000 - 300)
    expect(leaveOther(1500), 'from its top').toBe(120 + 2000 - 240)
  })

  it('hears the keys when nothing has the focus', async () => {
    await load()
    const passed = vi.fn()
    ctx.document.addEventListener('keydown', passed)
    expand(1)
    // A button that gets disabled loses it.
    ctx.document.activeElement.blur()
    key(ctx.document.body, 'ArrowRight')
    expect(passed).not.toHaveBeenCalled()
    key(ctx.document.body, 'Escape')
    expect(view()).toBe(null)
    key(ctx.document.body, 'Escape')
    expect(passed).toHaveBeenCalledTimes(1)
  })

  it('opens a cell from the history', async () => {
    await load()
    expect(ctx.qpyodide.expandedView.follow(2)).toBe(false)
    expand(1)
    expect(ctx.qpyodide.expandedView.follow(2)).toBe(true)
    expect(view()).toBe(area(2))
    // One that can't show is on the page.
    expect(ctx.qpyodide.expandedView.follow(3)).toBe(false)
    expect(view()).toBe(null)
  })

  it('has the variables come up from below on phones', async () => {
    await load({ width: 390 })
    expand(1)
    expect(closed()).toBe('')
    expect(view().dataset.sheet).toBe('')
    press('Show the variables')
    expect(view().dataset.sheet).toBe('variables')
    expect(ctx.document.activeElement).toBe($('.qpyodide-view-variables .qpyodide-close'))
    key(ctx.document.activeElement, 'Escape')
    expect(view().dataset.sheet).toBe('')
    expect(ctx.document.activeElement.getAttribute('aria-label')).toBe('Show the variables')
    press('Show the variables')
    $('.qpyodide-view-shade').click()
    expect(view().dataset.sheet).toBe('')
    key(ctx.document.activeElement, 'Escape')
    expect(view()).toBe(null)
  })

  describe('has a list of the cells', () => {
    const items = () => $$('.qpyodide-view-cell')
    const marks = () => items().map((item) => item.querySelector('.qpyodide-toc-mark').dataset.phase)
    const edited = () => items().map((item) => !item.querySelector('.qpyodide-view-edited').hidden)

    it('names them, shows their first line, and says how far each one is', async () => {
      await load()
      expand(1)
      expect(items().map((item) => [item.querySelector('.qpyodide-view-cell-name').textContent, item.querySelector('code').textContent])).toEqual([
        ['Look at the data', 'x1 = 1'], ['Fit a model', 'x2 = 2'], ['Plot it', 'x4 = 4'],
      ])
      expect(items().map((item) => item.getAttribute('aria-current'))).toEqual(['true', null, null])
      expect(marks()).toEqual(['idle', 'idle', 'idle'])
      start(4)
      expect(marks()).toEqual(['idle', 'idle', 'running'])
      await finish(4)
      expect(marks()).toEqual(['idle', 'idle', 'done'])
      expect(items()[2].querySelector('.qpyodide-toc-mark').getAttribute('aria-label')).toBe('Done')
    })

    it('goes to the one that is clicked', async () => {
      await load()
      expand(1)
      items()[2].click()
      expect(view()).toBe(area(4))
      expect(items().map((item) => item.getAttribute('aria-current'))).toEqual([null, null, 'true'])
      expect(ctx.document.activeElement).toBe(items()[2])
    })

    it('says whose code has changed since it ran', async () => {
      await load()
      expand(1)
      type(1, 'x1 = 9')
      expect(items()[0].querySelector('code').textContent).toBe('x1 = 9')
      expect(edited(), 'it has not run yet').toEqual([false, false, false])
      start(1)
      await finish(1)
      expect(edited()).toEqual([false, false, false])
      type(1, 'x1 = 10')
      expect(edited()).toEqual([true, false, false])
      expect($('.qpyodide-view-since').hidden, 'also next to the button').toBe(false)
      press('Back to the page')
      expect($('.qpyodide-view-since')).toBe(null)
    })

    it('opens and closes, and starts closed on narrower screens', async () => {
      await load({ width: 900 })
      expand(1)
      expect(closed()).toBe('cells variables')
      press('Cells')
      expect(closed()).toBe('variables')
      expect(items()).toHaveLength(3)
    })

    it('is not there for a single cell', async () => {
      await load({ cells: [cell(1)] })
      expand(1)
      expect($('.qpyodide-view-cells').hidden).toBe(true)
    })

    it('comes up from below on phones, with the history and the restart', async () => {
      await load({ width: 390 })
      expand(1)
      expect($('.qpyodide-view-bar .qpyodide-view-session')).toBe(null)
      press('Show the cells')
      expect(view().dataset.sheet).toBe('cells')
      expect($('.qpyodide-view-cells .qpyodide-view-session')).not.toBe(null)
      expect(ctx.document.activeElement).toBe(items()[0])
      items()[1].click()
      expect(view()).toBe(area(2))
      expect(view().dataset.sheet).toBe('')
    })
  })

  describe('runs several cells', () => {
    const runs = () => $$('.qpyodide-view-runs button')
    const offers = () => $$('.qpyodide-view-menu button')
    const names = (all) => all.map((each) => each.getAttribute('aria-label'))
    const off = (all) => all.map((each) => each.getAttribute('aria-disabled') === 'true')
    const news = () => $('.qpyodide-view-news')

    it('from the list, and from a menu that says how many', async () => {
      await load()
      expand(2)
      expect(names(runs())).toEqual(['Run above', 'Run all', 'Run below'])
      expect(names(offers())).toEqual(['Run above, 2 cells', 'Run all, 3 cells', 'Run below, 2 cells'])
      play()
      offers()[2].click()
      await vi.waitFor(() => expect(ran()).toEqual([2, 4]))
      await vi.waitFor(() => expect(off(runs())).toEqual([false, false, false]))
      runs()[0].click()
      await vi.waitFor(() => expect(ran()).toEqual([2, 4, 1, 2]))
    })

    it('has none above the first, and none below the last', async () => {
      await load()
      play()
      expand(1)
      expect([off(runs()), off(offers())]).toEqual([[true, false, false], [true, false, false]])
      runs()[0].click()
      press('Next cell: Fit a model')
      press('Next cell: Plot it')
      expect([off(runs()), off(offers())]).toEqual([[false, false, true], [false, false, true]])
      expect(ran()).toEqual([])
    })

    it('waits in line with hidden cells that prepare Python', async () => {
      const setup = cell(3, { context: 'setup' })
      await load({ cells: [setup, cell(1), cell(2), cell(4)] })
      expect(ctx.qpyodide.page.cells.map((each) => Boolean(each.pending))).toEqual([true, false, false, false])
      expand(2)
      expect(off(runs())).toEqual([false, false, false])
    })

    it('waits for what is running', async () => {
      await load()
      expand(1)
      start(4)
      expect([off(runs()), off(offers())]).toEqual([[true, true, true], [true, true, true]])
      // The arrow next to Run is off like Run itself, and has no menu to open.
      expect([off($$('.qpyodide-view-more')), $('.qpyodide-view-more').popoverTargetElement]).toEqual([[true], null])
    })

    it('says which other cell is running, and which one failed', async () => {
      await load()
      expand(1)
      expect(news().hidden).toBe(true)
      start(4)
      expect([news().hidden, news().querySelector('span:not([aria-hidden])').textContent]).toEqual([false, 'Running “Plot it”'])
      await finish(4)
      expect(news().hidden).toBe(true)
      play(2)
      runs()[1].click()
      await vi.waitFor(() => expect(news().textContent).toContain('Stopped at an error in “Fit a model”'))
      expect(ran().at(-1), 'the last one did not run').not.toBe(4)
      press('Show it')
      expect(view()).toBe(area(2))
      expect(news().hidden).toBe(true)
    })

    it('puts the list away on phones', async () => {
      await load({ width: 390 })
      expand(1)
      press('Show the cells')
      play()
      runs()[1].click()
      expect(view().dataset.sheet).toBe('')
      await vi.waitFor(() => expect(ran()).toEqual([1, 2, 4]))
    })

    it('offers nothing for a single cell', async () => {
      await load({ cells: [cell(1)] })
      expand(1)
      expect($('.qpyodide-view-more').hidden).toBe(true)
    })
  })

  describe('shows an exercise', () => {
    const HELP = (kind, text) => `<details class="qpyodide-help-source" data-exercise="ex01" data-kind="${kind}" data-number="1"><summary>x</summary><p>${text}</p></details>`
    const EXERCISE = `
      <header id="title-block-header"></header>
      <main id="quarto-document-content">
        <section id="data"><h2>Look at the data</h2><p>Text</p><div id="qpyodide-insertion-location-1"></div></section>
        <section id="turn"><h2>Your turn</h2><p id="first">How far do they go?</p><p>Use <code>mean()</code>.</p><div class="cell"><div id="qpyodide-insertion-location-2"></div></div>
          ${HELP('hint', 'Look it up.')}${HELP('solution', 'mean(x)')}</section>
        <section id="plot"><h2>Plot it</h2><p>More text</p><div id="qpyodide-insertion-location-4"></div></section>
      </main>`
    const exercises = { body: EXERCISE, cells: [cell(1), { ...cell(2, { label: 'ex01', exercise: 'true' }), solution: 'mean(x)' }, cell(4)], scripts: ['qpyodide-exercises.js', ...SCRIPTS] }
    const said = () => $('.qpyodide-view-said')
    const names = (root) => [...root.querySelectorAll('button')].filter((each) => !each.hidden).map((each) => each.textContent.trim())
    const judge = (correct) => ctx.qpyodide.page.cells[1].setVerdict({ correct, message: '' })
    /** The run that a button asked for begins. */
    const begin = () => engine.runs.at(-1).handlers.onStart?.()

    it('with what it asks above the code', async () => {
      await load(exercises)
      expand(2)
      expect($('.qpyodide-view-question').textContent.replace(/\s+/g, ' ').trim()).toBe('How far do they go?Use mean().')
      expect($$('#first'), 'one of each id').toHaveLength(1)
      press('Next cell: Plot it')
      expect($('.qpyodide-view-question'), 'the text above other cells is on the page').toBe(null)
      press('Back to the page')
      expect($$('#turn p')).toHaveLength(2 + 2)
    })

    it('with the hint, the solution and the way on under the verdict', async () => {
      await load(exercises)
      expand(2)
      expect(names(said())).toEqual(['Hint', 'Solution', 'Next: Plot it'])
      expect(said().contains($('.qpyodide-verdict'))).toBe(true)
      expect(said().previousElementSibling.matches('.qpyodide-editor')).toBe(true)
      judge(true)
      expect(said().textContent).toContain('Correct!')
      press('Next: Plot it')
      expect(view()).toBe(area(4))
      expect(said()).toBe(null)
    })

    it('without a way on after the last cell', async () => {
      await load({ ...exercises, cells: exercises.cells.slice(0, 2) })
      expand(2)
      expect(names(said())).toEqual(['Hint', 'Solution'])
    })

    it('and leaves the cell as it was', async () => {
      await load(exercises)
      judge(false)
      const before = area(2).outerHTML
      expand(2)
      press('Hint')
      press('Hint')
      press('Back to the page')
      expect(area(2).outerHTML).toBe(before)
    })

    it('and scrolls to a hint that opens', async () => {
      await load(exercises)
      const scrolls = []
      ctx.HTMLElement.prototype.scrollIntoView = function scrollIntoView() { scrolls.push(this.className) }
      expand(2)
      scrolls.length = 0
      press('Hint')
      expect(scrolls).toEqual(['qpyodide-help'])
      press('Hint')
      expect(scrolls, 'there is nothing to see').toHaveLength(1)
    })

    it('and keeps a closed output closed while it checks', async () => {
      await load(exercises)
      expand(2)
      press('Output')
      area(2).querySelector('.qpyodide-button-check').click()
      begin()
      expect(closed().split(' ')).toContain('output')
      await finish(2)
      area(2).querySelector('.qpyodide-button-run').click()
      begin()
      expect(closed().split(' ')).not.toContain('output')
    })
  })
})
