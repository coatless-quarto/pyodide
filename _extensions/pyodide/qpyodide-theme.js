// quarto-pyodide dark mode: keep every Monaco editor's theme in step with
// Quarto's light/dark toggle, which switches `quarto-dark` on the body.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  /** Every Monaco editor the page created. */
  qpyodide.editors = qpyodide.editors || new Set()

  /** The Monaco theme that matches the page. */
  qpyodide.monacoTheme = function monacoTheme(body = document.body) {
    return body && body.classList.contains('quarto-dark') ? 'vs-dark' : 'vs'
  }

  /** Re-theme the editors whenever the body's classes change. */
  qpyodide.watchTheme = function watchTheme(doc = document) {
    const observer = new MutationObserver(() => {
      const theme = qpyodide.monacoTheme(doc.body)
      for (const editor of qpyodide.editors) editor.updateOptions({ theme })
    })
    observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] })
    return observer
  }
})()
