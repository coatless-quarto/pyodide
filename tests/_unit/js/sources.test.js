import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// The filter inlines every one of these files into the page inside a
// <script> or <style> element. Either sequence below would end that element
// early or switch the HTML parser into a state that swallows the rest of the
// page.
const INLINED = [
  'qpyodide-worker.js',
  'qpyodide_runtime.py',
  'qpyodide_help.py',
  'qpyodide_exercises.py',
  'qpyodide-engine.js',
  'qpyodide-output.js',
  'qpyodide-plots.js',
  'qpyodide-editor.js',
  'qpyodide-theme.js',
  'qpyodide-status.js',
  'qpyodide-dialog.js',
  'qpyodide-help-pages.js',
  'qpyodide-history.js',
  'qpyodide-variables.js',
  'qpyodide-panel.js',
  'qpyodide-exercises.js',
  'qpyodide-slide-layout.js',
  'qpyodide-cells.js',
  'qpyodide-startup.js',
  'qpyodide-document-settings.js',
  'qpyodide-styling.css',
  'qpyodide-help-pages.css',
  'qpyodide-exercises.css',
  'qpyodide-slide-layout.css',
]

describe('inlined sources', () => {
  it.each(INLINED)('%s cannot break out of an inline script', (file) => {
    const source = readFileSync(`_extensions/pyodide/${file}`, 'utf8')
    expect(source).not.toMatch(/<\/script/i)
    expect(source).not.toContain('<!--')
  })
})
