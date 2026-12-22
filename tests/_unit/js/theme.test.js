import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

describe('theme sync', () => {
  let ctx
  let q

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-theme.js'])
    q = ctx.qpyodide
  })

  it('monacoTheme is vs on a light page', () => {
    expect(q.monacoTheme(ctx.document.body)).toBe('vs')
  })

  it('monacoTheme is vs-dark once body.quarto-dark is set', () => {
    ctx.document.body.classList.add('quarto-dark')
    expect(q.monacoTheme(ctx.document.body)).toBe('vs-dark')
  })

  // Quarto labels every page with a single theme `quarto-light`, dark ones too.
  it.each([
    ['rgb(34, 34, 34)', 'vs-dark'],
    ['rgb(255, 255, 255)', 'vs'],
    ['transparent', 'vs'],
  ])('goes by the background %s when the page has one theme', (background, theme) => {
    const { body } = ctx.document
    body.classList.add('quarto-light')
    body.style.backgroundColor = background
    expect(q.monacoTheme(body)).toBe(theme)
    q.watchTheme(ctx.document)
    expect(body.classList.contains('qpyodide-dark')).toBe(theme === 'vs-dark')
  })

  it('goes by the label when readers can switch, because the background follows later', () => {
    const { body, head } = ctx.document
    head.innerHTML = '<link class="quarto-color-scheme quarto-color-alternate">'
    body.classList.add('quarto-light')
    body.style.backgroundColor = 'rgb(34, 34, 34)'
    expect(q.monacoTheme(body)).toBe('vs')
    q.watchTheme(ctx.document)
    expect(body.classList.contains('qpyodide-dark')).toBe(false)
  })

  it('watchTheme updates registered editors when the body class changes', async () => {
    const updates = []
    q.editors.add({ updateOptions: (options) => updates.push(options) })
    q.watchTheme(ctx.document)
    ctx.document.body.classList.add('quarto-dark')
    await new Promise((resolve) => setTimeout(resolve))
    expect(updates).toEqual([{ theme: 'vs-dark' }])
    ctx.document.body.classList.replace('quarto-dark', 'quarto-light')
    await new Promise((resolve) => setTimeout(resolve))
    expect(updates).toEqual([{ theme: 'vs-dark' }, { theme: 'vs' }])
  })
})
