import { describe, it, expect } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

describe('test harness', () => {
  it('evaluates in a jsdom document', () => {
    const ctx = loadBrowserScripts([], { bodyHtml: '<p id="a">hi</p>' })
    expect(ctx.document.getElementById('a').textContent).toBe('hi')
  })

  it('passes globals into the context', () => {
    expect(loadBrowserScripts([], { globals: { answer: 42 } }).answer).toBe(42)
  })
})
