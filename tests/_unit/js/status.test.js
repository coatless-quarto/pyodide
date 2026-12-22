import { describe, it, expect } from 'vitest'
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

  it('mounts into #title-slide on revealjs', () => {
    const ctx = load('<section id="title-slide"></section>')
    ctx.qpyodide.status.mount(SHOW)
    expect(ctx.document.querySelector('#title-slide #qpyodide-status-message-area')).not.toBe(null)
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
