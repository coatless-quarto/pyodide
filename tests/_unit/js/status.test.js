import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const load = (bodyHtml = '<header id="title-block-header"><h1>T</h1></header>') =>
  loadBrowserScripts(['qpyodide-status.js'], { bodyHtml })

const SHOW = { showStartupMessage: true, showHeaderMessage: false, isolated: false }

describe('status header', () => {
  it('mounts into #title-block-header', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    const area = ctx.document.querySelector('#title-block-header > .quarto-title-meta > #qpyodide-status-message-area')
    expect(area).not.toBe(null)
    expect(area.querySelector('.quarto-title-meta-heading').textContent).toBe('Python')
    const text = ctx.document.getElementById('qpyodide-status-message-text')
    expect(text.tagName).toBe('P')
    expect(text.getAttribute('aria-live')).toBe('polite')
  })

  it('creates a header when there is no title block', () => {
    const ctx = load('<main><p id="first">text</p></main>')
    ctx.qpyodide.status.mount(SHOW)
    const header = ctx.document.querySelector('main').firstElementChild
    expect(header.tagName).toBe('HEADER')
    expect(header.id).toBe('title-block-header')
    expect(header.querySelector('#qpyodide-status-message-text')).not.toBe(null)
  })

  it('mounts once', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    ctx.qpyodide.status.mount(SHOW)
    expect(ctx.document.querySelectorAll('#qpyodide-status-message-area')).toHaveLength(1)
  })

  it('mounts nothing when showStartupMessage is false', () => {
    const ctx = load()
    ctx.qpyodide.status.mount({ ...SHOW, showStartupMessage: false })
    ctx.qpyodide.status.progress('Starting Python…')
    ctx.qpyodide.status.ready('3.14.2')
    expect(ctx.document.getElementById('qpyodide-status-message-area')).toBe(null)
  })

  it('progress shows the same dot as the panel and the message', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    ctx.qpyodide.status.progress('Starting Python…')
    const text = ctx.document.getElementById('qpyodide-status-message-text')
    expect(text.dataset.phase).toBe('starting')
    expect(text.querySelector('.qpyodide-mark').getAttribute('aria-hidden')).toBe('true')
    expect(text.textContent.trim()).toBe('Starting Python…')
  })

  it('progress text is not parsed as HTML', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    ctx.qpyodide.status.progress('Installing packages: <b>x</b>')
    expect(ctx.document.querySelector('#qpyodide-status-message-text b')).toBe(null)
  })

  it('fatal mounts even when hidden and shows the reason', () => {
    const ctx = load()
    ctx.qpyodide.status.mount({ ...SHOW, showStartupMessage: false })
    ctx.qpyodide.status.fatal('boom')
    expect(ctx.document.getElementById('qpyodide-status-message-text').textContent.trim()).toBe("Couldn't start: boom")
  })

  it('fatal mounts even when mount was never called', () => {
    const ctx = load()
    ctx.qpyodide.status.fatal('boom')
    expect(ctx.document.getElementById('qpyodide-status-message-text').textContent.trim()).toBe("Couldn't start: boom")
  })

  it('ready shows the Python version', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    ctx.qpyodide.status.progress('Starting Python…')
    ctx.qpyodide.status.ready('3.14.2')
    const text = ctx.document.getElementById('qpyodide-status-message-text')
    expect(text.textContent.trim()).toBe('Ready (version 3.14.2)')
    expect(text.dataset.phase).toBe('ready')
  })

  it('ready lists failed packages', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    ctx.qpyodide.status.ready('3.14.2', ['nope'])
    expect(ctx.document.getElementById('qpyodide-status-message-text').textContent.trim())
      .toBe("Ready (version 3.14.2). Couldn't install: nope")
  })

  it('header message reflects isolation', () => {
    const isolated = load()
    isolated.qpyodide.status.mount({ ...SHOW, showHeaderMessage: true, isolated: true })
    expect(isolated.document.getElementById('qpyodide-coop-coep-header').textContent)
      .toBe('Cross-origin isolated: Stop interrupts Python')

    const plain = load()
    plain.qpyodide.status.mount({ ...SHOW, showHeaderMessage: true, isolated: false })
    expect(plain.document.getElementById('qpyodide-coop-coep-header').textContent)
      .toBe('Not cross-origin isolated: Stop restarts Python')
  })

  it('no header message unless asked for', () => {
    const ctx = load()
    ctx.qpyodide.status.mount(SHOW)
    expect(ctx.document.getElementById('qpyodide-coop-coep-header')).toBe(null)
  })
})

describe('status message on slides', () => {
  const DECK = '<div class="reveal"><div class="slides"><section id="title-slide"></section></div></div>'
  let ctx
  let status

  const load = (bodyHtml = DECK) => {
    ctx = loadBrowserScripts(['qpyodide-status.js'], {
      bodyHtml,
      globals: { setTimeout: (...args) => setTimeout(...args), clearTimeout: (id) => clearTimeout(id) },
    })
    status = ctx.qpyodide.status
  }
  const toast = () => ctx.document.querySelector('.reveal > .quarto-startup-messages > .qpyodide-toast')
  const text = () => toast().querySelector('#qpyodide-status-message-text')
  const closer = () => toast().querySelector('[aria-label="Close"]')
  const hint = () => toast().querySelector('.qpyodide-toast-hint')

  beforeEach(() => {
    vi.useFakeTimers()
    load()
  })
  afterEach(() => vi.useRealTimers())

  it('sits outside the slides, so it shows on all of them', () => {
    status.mount(SHOW)
    status.progress('Loading Python…')
    expect(toast().hidden).toBe(false)
    expect(text().dataset.phase).toBe('starting')
    expect(text().textContent.trim()).toBe('Loading Python…')
    expect(ctx.document.querySelector('#title-slide').childElementCount).toBe(0)
  })

  it('shares its corner with quarto-webr, whichever comes first', () => {
    load('<div class="reveal"><div class="slides"></div><div class="quarto-startup-messages"><div id="other"></div></div></div>')
    status.mount(SHOW)
    expect(ctx.document.querySelectorAll('.quarto-startup-messages')).toHaveLength(1)
    expect(ctx.document.querySelector('#other + .qpyodide-toast')).not.toBe(null)
  })

  it('goes away by itself once Python is ready, and not before', () => {
    status.mount(SHOW)
    status.progress('Loading Python…')
    vi.advanceTimersByTime(60000)
    expect(toast().hidden).toBe(false)
    status.ready('3.14.2')
    expect(text().textContent.trim()).toBe('Python is ready')
    expect(toast().hidden).toBe(false)
    vi.advanceTimersByTime(10000)
    expect(toast().hidden).toBe(true)
  })

  it('goes once the reader runs something, as it would cover the output', () => {
    status.mount(SHOW)
    status.progress('Loading Python…')
    status.runStarted()
    expect(toast().hidden, 'Python is not ready yet, which is still news').toBe(false)
    status.ready('3.14.2')
    expect(toast().hidden).toBe(true)
    status.progress('Restarting Python…')
    status.ready('3.14.2')
    expect(toast().hidden).toBe(false)
    status.runStarted()
    expect(toast().hidden).toBe(true)
  })

  it('does not stay over the output of the run that made Python load', () => {
    status.offerTools(() => {})
    status.mount(SHOW)
    status.waiting()
    expect(toast().hidden).toBe(true)
    status.runStarted()
    status.progress('Loading Python…')
    expect(toast().hidden).toBe(false)
    expect(hint(), 'nobody has read it yet').not.toBe(null)
    status.ready('3.14.2')
    expect(toast().hidden).toBe(true)
  })

  it('waits for a reader who is pointing at it', () => {
    status.mount(SHOW)
    const matches = vi.spyOn(toast(), 'matches').mockReturnValue(true)
    status.ready('3.14.2')
    vi.advanceTimersByTime(60000)
    expect(toast().hidden).toBe(false)
    expect(matches).toHaveBeenCalledWith(':hover, :focus-within')
    matches.mockReturnValue(false)
    vi.advanceTimersByTime(10000)
    expect(toast().hidden).toBe(true)
  })

  it('says where the tools are, and opens them', () => {
    const open = vi.fn()
    status.mount(SHOW)
    status.progress('Loading Python…')
    expect(hint()).toBe(null)
    status.offerTools(open)
    expect(hint().textContent).toBe('Find variables, history and restart in the menu under Tools.')
    const elsewhere = vi.fn()
    ctx.document.addEventListener('click', elsewhere)
    hint().querySelector('button').click()
    expect(open).toHaveBeenCalledOnce()
    expect(elsewhere, 'would close them again').not.toHaveBeenCalled()
    expect(toast().hidden).toBe(true)
  })

  it('says where the tools are on slides without a menu', () => {
    status.offerTools(() => {}, 'at the ', 'bottom left')
    status.mount(SHOW)
    expect(hint().textContent).toBe('Find variables, history and restart at the bottom left.')
  })

  it('knows the tools when it hears of them first, and says so once', () => {
    status.offerTools(() => {})
    status.mount(SHOW)
    status.ready('3.14.2')
    expect(hint()).not.toBe(null)
    vi.advanceTimersByTime(20000)
    status.progress('Restarting Python…')
    expect(toast().hidden).toBe(false)
    expect(hint(), 'who restarts has found them').toBe(null)
  })

  it('leaves the hint out when there is a problem to read about', () => {
    status.offerTools(() => {})
    status.mount(SHOW)
    status.fatal('boom')
    expect(hint()).toBe(null)
  })

  it('comes back for a restart, even one that begins right after Python was ready', () => {
    status.mount(SHOW)
    status.ready('3.14.2')
    vi.advanceTimersByTime(1000)
    status.progress('Restarting Python…')
    vi.advanceTimersByTime(60000)
    expect(toast().hidden).toBe(false)
    status.ready('3.14.2')
    vi.advanceTimersByTime(10000)
    status.progress('Restarting Python…')
    expect(toast().hidden).toBe(false)
  })

  it('stays closed for the rest of that start', () => {
    status.mount(SHOW)
    status.progress('Loading Python…')
    closer().click()
    expect(toast().hidden).toBe(true)
    status.progress('Installing numpy…')
    status.ready('3.14.2')
    expect(toast().hidden).toBe(true)
    status.progress('Restarting Python…')
    expect(toast().hidden).toBe(false)
  })

  it('stays until closed when something went wrong, also after the reader closed it before', () => {
    status.mount(SHOW)
    status.progress('Loading Python…')
    closer().click()
    status.ready('3.14.2', ['nope'])
    vi.advanceTimersByTime(60000)
    expect(toast().hidden).toBe(false)
    expect(text().textContent.trim()).toBe('Python is ready')
    expect(toast().textContent).toContain("Couldn't install: nope")
    closer().click()
    status.fatal('boom')
    vi.advanceTimersByTime(60000)
    expect(toast().hidden).toBe(false)
    expect(text().textContent.trim()).toBe("Python couldn't start")
    expect(toast().textContent).toContain('boom')
  })

  it('without a startup message, only says that Python could not start', () => {
    status.mount({ ...SHOW, showStartupMessage: false })
    status.progress('Loading Python…')
    expect(toast()).toBe(null)
    status.fatal('boom')
    expect(toast().hidden).toBe(false)
  })

  it('keeps the keys that press its button from turning the slide, and no others', () => {
    status.mount(SHOW)
    status.progress('Loading Python…')
    const heard = []
    ctx.document.addEventListener('keydown', (event) => heard.push(event.key))
    for (const key of [' ', 'Enter', 'ArrowRight']) {
      closer().dispatchEvent(new ctx.KeyboardEvent('keydown', { key, bubbles: true }))
    }
    expect(heard).toEqual(['ArrowRight'])
  })

  it('says what Stop does if the author asks', () => {
    status.mount({ ...SHOW, showHeaderMessage: true })
    expect(toast().textContent).toContain('Not cross-origin isolated: Stop restarts Python')
  })
})
