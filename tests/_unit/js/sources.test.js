import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// Both files are inlined into the page inside <script type="text/plain">.
// Either sequence below would end that element early or switch the HTML
// parser into a state that swallows the rest of the page.
describe('inlined sources', () => {
  it.each(['qpyodide-worker.js', 'qpyodide_runtime.py'])('%s cannot break out of an inline script', (file) => {
    const source = readFileSync(`_extensions/pyodide/${file}`, 'utf8')
    expect(source).not.toMatch(/<\/script/i)
    expect(source).not.toContain('<!--')
  })
})
