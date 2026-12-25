import { describe, it, expect, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const PAGE = '<div id="quarto-content"><main id="quarto-document-content"><p>doc</p></main></div>'

// A Quarto page with a table of contents: three sections, the last nested.
const TOC_PAGE = `
  <div id="quarto-margin-sidebar"><nav id="TOC" role="doc-toc"><ul>
    <li><a href="#one" class="nav-link" data-scroll-target="#one">One</a></li>
    <li><a href="#two" class="nav-link" data-scroll-target="#two">Two</a>
      <ul class="collapse"><li><a href="#two-a" class="nav-link" data-scroll-target="#two-a">Two A</a></li></ul></li>
  </ul></nav></div>
  <main id="quarto-document-content">
    <section id="one"></section>
    <section id="two"><section id="two-a"><section id="too-deep"></section></section></section>
  </main>`

describe('the Python panel', () => {
  let ctx
  let engine

  const load = (bodyHtml = PAGE, globals = {}, options = {}) => {
    ctx = loadBrowserScripts(['qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-variables.js', 'qpyodide-panel.js'], { bodyHtml, globals })
    engine = { restarts: 0, restart() { this.restarts += 1 } }
    const panel = new ctx.qpyodide.PagePanel({ engine, delay: 0, ...options })
    panel.mount()
    return panel
  }

  /** A stand-in for an interactive cell: runs wait until the test ends them. */
  const makeCell = (id, { label = `unnamed-chunk-${id}`, context = 'interactive', envir, into } = {}) => {
    const element = ctx.document.createElement('div')
    element.id = `qpyodide-interactive-area-${id}`
    ctx.document.querySelector(into || 'main').append(element)
    const cell = {
      id, label, element, options: { context, envir }, phase: 'idle', pending: null, seconds: 0, onPhase: null, runs: 0,
      activityText: '',
      set(phase, seconds = 0) {
        cell.phase = phase
        cell.seconds = seconds
        cell.onPhase?.(cell)
      },
      run(code, { onDone } = {}) {
        if (cell.pending) return null
        cell.runs += 1
        cell.pending = { onDone }
        cell.set('queued')
        return {}
      },
      end(phase, result = {}) {
        const { onDone } = cell.pending
        cell.pending = null
        cell.set(phase)
        onDone?.({ stopped: phase === 'stopped', error: phase === 'error' ? {} : null, ...result })
      },
      stop: vi.fn(() => { if (cell.phase === 'queued') cell.end('skipped', { stopped: true }) }),
      setPhase(phase) { cell.set(phase) },
    }
    return cell
  }

  const cells = (panel, ...list) => {
    panel.watch(list)
    return list
  }
  const $ = (selector) => ctx.document.querySelector(selector)
  const text = (selector) => $(selector).textContent.replace(/\s+/g, ' ').trim()
  const headline = () => text('#qpyodide-page-status .qpyodide-page-headline')
  const detail = () => text('#qpyodide-page-status .qpyodide-page-detail')

  const actions = (root) => [...$(root).querySelectorAll('a[role="button"]:not([hidden])')].map((action) => action.textContent.trim())

  it("puts its controls in a new margin sidebar, as one of Quarto's own lists of links", () => {
    load()
    const sidebar = $('#quarto-margin-sidebar')
    expect(sidebar.nextElementSibling.id).toBe('quarto-document-content')
    // The theme styles this class, so the panel matches the rest of the margin.
    const panel = sidebar.querySelector('.quarto-code-links.qpyodide-panel')
    expect([panel.getAttribute('role'), panel.getAttribute('aria-label')]).toEqual(['group', 'Python'])
    expect(text('.qpyodide-panel > h2')).toBe('Python')
    // Always there, so that news never moves the links below it.
    expect(text('.qpyodide-panel > h2 + .qpyodide-page-status + ul')).not.toBe('')
    expect(actions('.qpyodide-panel > ul')).toEqual(['Run all cells', 'View variables', 'View history', 'Restart'])
    expect($('#qpyodide-restart').title).toBe('Restart Python (clears variables)')
  })

  it('lists the variables of each environment in the order of the page', () => {
    const panel = load()
    Object.assign(engine, { state: 'ready', on() { return this }, requestVariables() {} })
    cells(panel, makeCell(1, { envir: 'ex02' }), makeCell(2, { envir: 'ex01', context: 'setup' }), makeCell(3))
    $('#qpyodide-view-variables').click()
    panel.variables.show(['ex01', 'ex02'].map((envir) => ({ name: 'x', type: 'int', value: '1', envir })))
    expect([...ctx.document.querySelectorAll('#qpyodide-variables th[scope="rowgroup"]')].map((title) => title.textContent)).toEqual(['ex02', 'ex01'])
  })

  it('its links answer to the space bar, as buttons do', () => {
    load()
    const restart = $('#qpyodide-restart')
    const press = new ctx.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    restart.dispatchEvent(press)
    expect(engine.restarts).toBe(1)
    expect(press.defaultPrevented, 'the page would scroll').toBe(true)
  })

  it('can sit in the corner at every width instead', () => {
    const panel = load(TOC_PAGE, {}, { placement: 'corner' })
    expect(panel.visible).toBe(true)
    expect($('#quarto-margin-sidebar .qpyodide-panel')).toBe(null)
    expect($('#qpyodide-float').classList.contains('qpyodide-float-always')).toBe(true)
    const [a] = cells(panel, makeCell(1, { into: '#one' }))
    a.run()
    expect($('#TOC .qpyodide-toc-mark')).not.toBe(null)
  })

  it('sits in the corner of a dashboard, which has no margin', () => {
    ctx = loadBrowserScripts(['qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-variables.js', 'qpyodide-panel.js'], { bodyHtml: PAGE })
    ctx.document.body.className = 'quarto-dashboard'
    new ctx.qpyodide.PagePanel({ engine: {}, delay: 0 }).mount()
    expect($('#quarto-margin-sidebar')).toBe(null)
    expect($('#qpyodide-float').classList.contains('qpyodide-float-always')).toBe(true)
  })

  it('makes no sidebar for the corner', () => {
    load(PAGE, {}, { placement: 'corner' })
    expect($('#quarto-margin-sidebar')).toBe(null)
  })

  it('can be left out, marks and all', () => {
    const panel = load(TOC_PAGE, {}, { placement: 'none' })
    expect(panel.visible).toBe(false)
    const [a] = cells(panel, makeCell(1, { into: '#one' }))
    a.run()
    expect($('.qpyodide-panel, #qpyodide-float, .qpyodide-toc-mark')).toBe(null)
  })

  it('stays calm for cells that finish at once', () => {
    vi.useFakeTimers()
    try {
      const panel = load(PAGE, { setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args) }, { delay: 400 })
      const [a] = cells(panel, makeCell(1))
      panel.ready('3.14.2')
      a.run()
      a.set('running')
      expect(headline()).toBe('Ready')
      a.end('done')
      vi.advanceTimersByTime(1000)
      expect(headline()).toBe('Ready')
      a.run()
      a.set('running')
      vi.advanceTimersByTime(400)
      expect(headline()).toBe('Running cell 1')
      a.end('done')
      expect(headline()).toBe('Ready')
    } finally {
      vi.useRealTimers()
    }
  })

  // `page-layout: full` runs the text under the right margin when Quarto has
  // nothing to put there.
  it('makes room for the panel on a full-width page', () => {
    const header = '<header id="title-block-header"><div class="quarto-title-meta column-page"></div></header>'
    load(PAGE.replace('<main ', '<main class="content column-page" ').replace('<p>', `${header}<p>`))
    expect($('main').className).toBe('content column-page-left')
    // Quarto folds the margin away as long as anything reaches into it.
    expect($('.quarto-title-meta').className).toBe('quarto-title-meta column-page-left')
  })

  it('joins an existing margin sidebar', () => {
    load(TOC_PAGE)
    expect(ctx.document.querySelectorAll('#quarto-margin-sidebar')).toHaveLength(1)
    expect($('#quarto-margin-sidebar #TOC + .qpyodide-panel')).not.toBe(null)
  })

  it('the buttons restart Python and open the history', () => {
    load()
    $('#qpyodide-restart').click()
    expect(engine.restarts).toBe(1)
    $('#qpyodide-view-history').click()
    expect($('#qpyodide-history-dialog').open).toBe(true)
  })

  it('has the same controls in a floating button for narrow screens', () => {
    load()
    expect($('details#qpyodide-float').classList.contains('qpyodide-float-always')).toBe(false)
    expect(actions('#qpyodide-float')).toEqual(['Run all cells', 'View variables', 'View history', 'Restart'])
    const ids = [...ctx.document.querySelectorAll('[id]')].map((node) => node.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('follows Python from download to ready, and says when it could not start', () => {
    const panel = load()
    panel.progress('Loading Python…')
    expect(headline()).toBe('Loading Python…')
    expect($('.qpyodide-panel > h2').dataset.phase).toBe('starting')
    panel.ready('3.14.2')
    expect(headline()).toBe('Ready')
    expect($('.qpyodide-panel > h2').dataset.phase).toBe('ready')
    // The version is there for whoever looks for it, but takes no room.
    expect($('.qpyodide-panel').textContent).not.toContain('3.14')
    expect($('.qpyodide-panel > h2').title).toBe('Ready, version 3.14.2')
    expect(text('#qpyodide-float summary')).toBe('Python is ready')
    panel.fatal('blocked')
    expect(detail()).toBe('blocked')
    expect(headline()).toBe("Python couldn't start")
    expect($('.qpyodide-panel > h2').dataset.phase).toBe('failed')
    expect($('.qpyodide-panel > h2').title).toBe('')
  })

  it('names packages that could not be installed', () => {
    const panel = load()
    panel.ready('3.14.2', ['nope'])
    expect(detail()).toBe("Couldn't install: nope")
  })

  it('the corner menu closes after a choice, on Escape and on a click elsewhere', () => {
    load()
    const float = $('#qpyodide-float')
    float.open = true
    $('#qpyodide-restart-float').click()
    expect(float.open).toBe(false)
    float.open = true
    float.dispatchEvent(new ctx.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(float.open).toBe(false)
    float.open = true
    $('main').click()
    expect(float.open).toBe(false)
  })

  it('names the running cell, links to it, and counts the ones waiting', () => {
    const panel = load()
    const [a, b, c] = cells(panel, makeCell(1), makeCell(2, { label: 'greet' }), makeCell(3))
    panel.ready('3.14.2')
    a.run()
    b.run()
    c.run()
    a.set('running', 3)
    expect(headline()).toBe('Running cell 1')
    expect(text('#qpyodide-page-status')).toBe('Running cell 1, 2 waiting')
    expect($('#qpyodide-page-status .qpyodide-page-headline').getAttribute('href')).toBe('#qpyodide-interactive-area-1')
    a.set('waiting')
    expect(headline()).toBe('Cell 1 needs an answer')
    a.end('done')
    b.activityText = 'Installing numpy'
    b.set('installing')
    expect(headline()).toBe('Installing numpy')
    expect(text('#qpyodide-page-status')).toBe('Installing numpy for greet, 1 waiting')
    b.set('waiting')
    expect(headline()).toBe('greet needs an answer')
    b.end('done')
    // The last one has room for its time.
    c.set('running', 3)
    expect(text('#qpyodide-page-status')).toBe('Running cell 3, 3 s')
    c.end('done')
    expect(headline()).toBe('Ready')
    expect($('#qpyodide-page-status .qpyodide-page-headline').hasAttribute('href')).toBe(false)
    expect(detail()).toBe('')
  })

  it('Run all runs every interactive cell in order and leaves setup cells alone', () => {
    const panel = load()
    const [setup, a, b] = cells(panel, makeCell(1, { context: 'setup' }), makeCell(2), makeCell(3))
    $('#qpyodide-run-all').click()
    expect([setup.runs, a.runs, b.runs]).toEqual([0, 1, 1])
  })

  it('Run all stops at the first error and links to it', () => {
    const panel = load()
    const [a, b, c] = cells(panel, makeCell(1), makeCell(2), makeCell(3))
    panel.ready('3.14.2')
    $('#qpyodide-run-all').click()
    a.set('running')
    a.end('done')
    b.set('running')
    b.end('error')
    expect(c.phase).toBe('skipped')
    expect($('.qpyodide-page-headline').classList.contains('qpyodide-visually-hidden'), 'the error takes the place of "Ready"').toBe(true)
    expect(detail()).toBe('Stopped at an error in cell 2')
    expect($('#qpyodide-page-status .qpyodide-page-detail a').getAttribute('href')).toBe('#qpyodide-interactive-area-2')
    b.run()
    expect(detail()).not.toContain('Stopped')
  })

  it('Run all also ends when the reader stops a running cell, but not a queued one', () => {
    const panel = load()
    const [a, b, c] = cells(panel, makeCell(1), makeCell(2), makeCell(3))
    $('#qpyodide-run-all').click()
    b.stop()
    expect(c.phase).toBe('queued')
    a.set('running')
    a.end('stopped')
    expect(c.phase).toBe('skipped')
  })

  it('a cell the reader runs alone does not stop others when it fails', () => {
    const panel = load()
    const [a, b] = cells(panel, makeCell(1), makeCell(2))
    a.run()
    b.run()
    a.set('running')
    a.end('error')
    expect(b.phase).toBe('queued')
  })

  it('Stop takes the place and the focus of Run all while cells are busy, and withdraws the queue before the running cell', () => {
    const panel = load()
    const [a, b] = cells(panel, makeCell(1), makeCell(2))
    panel.ready('3.14.2')
    const stop = $('#qpyodide-stop-all')
    const run = $('#qpyodide-run-all')
    expect([run.hidden, stop.hidden]).toEqual([false, true])
    run.focus()
    a.run()
    b.run()
    a.set('running')
    expect([run.hidden, stop.hidden]).toEqual([true, false])
    expect(ctx.document.activeElement).toBe(stop)
    stop.click()
    expect(b.stop.mock.invocationCallOrder[0]).toBeLessThan(a.stop.mock.invocationCallOrder[0])
  })

  it('marks sections in the table of contents, the most urgent cell winning', () => {
    const panel = load(TOC_PAGE)
    const mark = (id) => $(`#TOC a[href="#${id}"] .qpyodide-toc-mark`)?.dataset.phase
    const [a, b, c] = cells(panel, makeCell(1, { into: '#one' }), makeCell(2, { into: '#one' }), makeCell(3, { into: '#too-deep' }))
    expect([mark('one'), mark('two')], 'from the start').toEqual(['idle', 'idle'])
    a.run()
    b.run()
    c.run()
    a.set('running')
    expect(mark('one')).toBe('running')
    // "Two A" is folded away, so its parent carries the mark.
    expect([mark('two'), mark('two-a')]).toEqual(['queued', undefined])
    $('#TOC ul ul').classList.remove('collapse')
    a.end('done')
    expect(mark('one')).toBe('queued')
    expect([mark('two'), mark('two-a')]).toEqual([undefined, 'queued'])
    expect($('#TOC a[href="#one"] .qpyodide-toc-mark').getAttribute('aria-label')).toBe('Queued')
    b.end('error')
    expect(mark('one')).toBe('error')
    b.run()
    b.end('done')
    expect(mark('one')).toBe('done')
    panel.progress('Restarting Python…')
    panel.restarting()
    expect(mark('one')).toBe('idle')
  })

  it('moves a mark when the table of contents unfolds while scrolling', async () => {
    const panel = load(TOC_PAGE)
    const [a] = cells(panel, makeCell(1, { into: '#two-a' }))
    a.run()
    expect($('#TOC a[href="#two"] .qpyodide-toc-mark')).not.toBe(null)
    $('#TOC ul ul').classList.remove('collapse')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect($('#TOC a[href="#two"] .qpyodide-toc-mark')).toBe(null)
    expect($('#TOC a[href="#two-a"] .qpyodide-toc-mark')).not.toBe(null)
  })

  it('a section is only done once all its cells are', () => {
    const panel = load(TOC_PAGE)
    const [a] = cells(panel, makeCell(1, { into: '#one' }), makeCell(2, { into: '#one' }))
    const mark = () => { const { dataset, title } = $('#TOC .qpyodide-toc-mark'); return [dataset.phase, title] }
    expect(mark()).toEqual(['idle', 'Not run yet'])
    a.run()
    a.end('done')
    expect(mark()).toEqual(['idle', 'Not finished'])
  })

  it('an exercise with a Check button is done once its answer is right', () => {
    const panel = load(TOC_PAGE)
    const [a, b] = cells(panel, makeCell(1, { into: '#one' }), makeCell(2, { into: '#one' }))
    a.checkButton = ctx.document.createElement('button')
    const after = (cell, verdict) => {
      cell.verdict = verdict
      cell.run()
      cell.end('done')
      const { dataset, title } = $('#TOC .qpyodide-toc-mark')
      return [dataset.phase, title]
    }
    expect(after(a, null)).toEqual(['idle', 'Not finished'])
    expect(after(b, null)).toEqual(['idle', 'Not checked yet'])
    expect(after(a, { correct: false })).toEqual(['wrong', 'Not correct yet'])
    expect(after(a, null), 'running it says nothing about the answer').toEqual(['idle', 'Not checked yet'])
    expect(after(a, { correct: true })).toEqual(['done', 'Done'])
    expect(after(a, { correct: null }), 'nobody can tell').toEqual(['done', 'Done'])
  })

  it('sections without cells have no mark', () => {
    const panel = load(TOC_PAGE)
    cells(panel, makeCell(1, { into: '#one' }))
    expect(ctx.document.querySelectorAll('.qpyodide-toc-mark')).toHaveLength(1)
  })

  it('in revealjs, adds its links to the tools menu once Reveal is ready', () => {
    const ready = []
    load(
      '<div class="reveal"><div class="slides"></div><div class="slide-menu-button"></div></div>' +
        '<div data-panel="Custom0"><ul class="slide-menu-items"><li class="slide-tool-item" data-item="0"><a>Tool</a></li></ul></div>',
      { Reveal: { isReady: () => false, on: (event, handler) => ready.push([event, handler]) } },
    )
    expect(ctx.document.querySelectorAll('.slide-menu-items li')).toHaveLength(1)
    expect(ready.map(([event]) => event)).toEqual(['ready'])
    ready[0][1]()
    const items = [...ctx.document.querySelectorAll('.slide-tool-item')]
    // The menu's arrow keys follow these numbers.
    expect(items.map((li) => li.dataset.item)).toEqual(['0', '1', '2', '3', '4'])
    expect(items.slice(1).map((li) => li.textContent.trim())).toEqual(['Run all cells', 'View variables', 'View history', 'Restart'])
    expect(items.slice(1).map((li) => li.querySelector('kbd > i').dataset.icon)).toEqual(['play', 'table', 'clock-rotate-left', 'rotate-right'])
    expect($('#quarto-margin-sidebar')).toBe(null)
    expect($('#qpyodide-float')).toBe(null)
  })

  // A deck with the menu Quarto builds: a list of slides, a list of tools and
  // the button that opens them. The second slide is part of a stack.
  const deck = (options) => {
    const menu = { closeMenu: vi.fn(), openPanel: vi.fn() }
    const indices = { first: { h: 0 }, second: { h: 1, v: 1 } }
    const panel = load(
      `<div class="reveal"><div class="slides"><section id="first"></section><section class="stack"><section id="second"></section></section></div>
        <div class="slide-menu-button"><a href="#"></a></div></div>
      <div class="slide-menu-wrapper"><nav class="slide-menu">
        <div data-panel="Slides"><ul class="slide-menu-items">
          <li class="slide-menu-item" data-slide-h="0" data-slide-v="0"><span class="slide-menu-item-title">First</span></li>
          <li class="slide-menu-item-vertical" data-slide-h="1" data-slide-v="1"><span class="slide-menu-item-title">Second</span></li>
        </ul></div>
        <div data-panel="Custom0"><ul class="slide-menu-items"></ul></div>
      </nav></div>`,
      { Reveal: { isReady: () => true, on: () => {}, getIndices: (slide) => indices[slide.id], getPlugin: () => menu } },
      options,
    )
    return { panel, menu }
  }

  it('in revealjs, marks the slides with cells in the menu', () => {
    const { panel } = deck()
    const [a, b] = cells(panel, makeCell(1, { into: '#first' }), makeCell(2, { into: '#second' }))
    panel.ready('3.14.2')
    a.run()
    a.end('done')
    b.run()
    b.set('running')
    const marks = [...ctx.document.querySelectorAll('[data-panel="Slides"] li')].map((li) => li.querySelector('.qpyodide-toc-mark')?.dataset.phase)
    expect(marks).toEqual(['done', 'running'])
  })

  it('in revealjs, the tools menu says what Python is doing and can stop it', () => {
    const { panel, menu } = deck()
    const [a] = cells(panel, makeCell(1, { into: '#first' }))
    const status = () => text('.qpyodide-menu-status')
    const button = () => $('.slide-menu-button').dataset.phase
    const tool = () => $('#qpyodide-run-all')
    expect([status(), button()]).toEqual(['Python Loading Python…', 'starting'])
    panel.ready('3.14.2')
    expect([status(), button()]).toEqual(['Python Ready', 'ready'])

    tool().click()
    expect(a.runs).toBe(1)
    expect(menu.closeMenu, 'as the other tools do').toHaveBeenCalledTimes(1)
    a.set('running')
    expect([status(), button()]).toEqual(['Python Running cell 1', 'running'])
    expect(tool().textContent.trim()).toBe('Stop all cells')
    expect(tool().querySelector('i').dataset.icon).toBe('stop')
    tool().click()
    expect(a.stop).toHaveBeenCalled()
    expect(a.runs).toBe(1)
    a.end('stopped')
    expect(tool().textContent.trim()).toBe('Run all cells')

    // The title slide keeps its status line.
    expect(panel.visible).toBe(false)
  })

  it('in revealjs, lets the startup message open the tools', () => {
    const onTools = vi.fn()
    const { menu } = deck({ onTools })
    onTools.mock.calls[0][0]()
    expect(menu.openPanel).toHaveBeenCalledWith(null, 'Custom0')
  })

  describe('in revealjs without a menu', () => {
    const DECK = '<div class="reveal"><div class="slides"><section id="first"></section></div></div>'
    const Reveal = { isReady: () => true, on: () => {} }
    const button = () => $('.reveal > .quarto-slide-buttons > details.qpyodide-slide-button')
    const press = (target, key) => {
      const heard = vi.fn()
      ctx.document.addEventListener('keydown', heard, { once: true })
      target.dispatchEvent(new ctx.KeyboardEvent('keydown', { key, bubbles: true }))
      ctx.document.removeEventListener('keydown', heard)
      return heard.mock.calls.length > 0
    }

    it('opens the links from a button in the corner', () => {
      const panel = load(DECK, { Reveal })
      const [a] = cells(panel, makeCell(1, { into: '#first' }))
      panel.ready('3.14.2')
      expect(panel.visible, 'the title slide keeps its status line').toBe(false)
      expect($('#qpyodide-float')).toBe(null)
      expect(button().open).toBe(false)
      expect(button().querySelector('summary i').dataset.icon).toBe('python')
      expect(actions('.qpyodide-slide-button')).toEqual(['Run all cells', 'View variables', 'View history', 'Restart'])
      button().open = true
      $('#qpyodide-run-all').click()
      expect(a.runs).toBe(1)
      expect(button().open, 'closes after a choice').toBe(false)
    })

    it('is there when a menu has no button of its own', () => {
      load(`${DECK}<div data-panel="Custom0"><ul class="slide-menu-items"></ul></div>`, { Reveal })
      expect(button()).not.toBe(null)
      expect($('[data-panel="Custom0"] li')).toBe(null)
    })

    it('says on the button what Python is doing', () => {
      const panel = load(DECK, { Reveal })
      const [a] = cells(panel, makeCell(1, { into: '#first' }))
      const state = () => [text('.qpyodide-slide-button summary'), $('.qpyodide-slide-button summary').dataset.phase]
      expect(state()).toEqual(['Loading Python…', 'starting'])
      panel.ready('3.14.2')
      expect(state()).toEqual(['Python is ready', 'ready'])
      a.run()
      a.set('running')
      expect(state()).toEqual(['Running cell 1', 'running'])
    })

    it('closes on Escape and on a click elsewhere, and keeps its keys from the slides', () => {
      load(DECK, { Reveal })
      const summary = button().querySelector('summary')
      button().open = true
      expect(press(summary, 'Escape')).toBe(false)
      expect(button().open).toBe(false)
      expect(ctx.document.activeElement).toBe(summary)
      expect(press(summary, 'Escape'), 'shows all slides').toBe(true)
      expect([' ', 'Enter', 'ArrowRight'].map((key) => press(summary, key))).toEqual([false, false, true])
      button().open = true
      $('.slides').click()
      expect(button().open).toBe(false)
    })

    it('lets go of the keys after a click, so that the space bar moves on', () => {
      load(DECK, { Reveal })
      const summary = button().querySelector('summary')
      const click = (target) => target.dispatchEvent(new ctx.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      summary.focus()
      button().open = true
      click(summary)
      expect(ctx.document.activeElement).toBe(ctx.document.body)
      button().open = true
      $('#qpyodide-view-variables').focus()
      click($('#qpyodide-view-variables'))
      expect(ctx.document.activeElement).not.toBe(summary)
    })

    it('shares the corner with quarto-webr', () => {
      load(DECK.replace(/<\/div>$/, '<div class="quarto-slide-buttons"><details class="qwebr-slide-button"></details></div></div>'), { Reveal })
      expect($('.quarto-slide-buttons').children).toHaveLength(2)
      expect(ctx.document.querySelectorAll('.quarto-slide-buttons')).toHaveLength(1)
    })

    it('can be opened by the startup message', () => {
      const onTools = vi.fn()
      load(DECK, { Reveal }, { onTools })
      const [open, ...words] = onTools.mock.calls[0]
      expect(words).toEqual(['at the ', 'bottom left'])
      open()
      expect(button().open).toBe(true)
    })
  })
})
