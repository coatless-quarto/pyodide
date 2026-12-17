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
