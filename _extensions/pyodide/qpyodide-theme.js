// quarto-pyodide dark mode: follow the page, whether it is dark for good or
// has Quarto's light/dark toggle, which switches `quarto-dark` on the body.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  /** Every Monaco editor the page created. */
  qpyodide.editors = qpyodide.editors || new Set()

  /** Whether `color`, as the browser reports it, is a dark one. */
  function isDarkColor(color) {
    const [red, green, blue, alpha = 1] = (color.match(/[\d.]+/g) || []).map(Number)
    return blue !== undefined && alpha > 0 && 0.299 * red + 0.587 * green + 0.114 * blue < 128
  }

  /**
   * Whether the page is dark. Quarto's label on the body only counts when the
   * page has a toggle: with a single theme it says `quarto-light` regardless,
   * so look at the page itself.
   */
  function isDark(body) {
    if (body.classList.contains('quarto-dark')) return true
    if (body.ownerDocument.querySelector('link.quarto-color-alternate')) return false
    return isDarkColor(getComputedStyle(body).backgroundColor)
  }

  /** The Monaco theme that matches the page. */
  qpyodide.monacoTheme = function monacoTheme(body = document.body) {
    return isDark(body) ? 'vs-dark' : 'vs'
  }

  /** Tell our styles about a dark page, and re-theme the editors whenever the body's classes change. */
  qpyodide.watchTheme = function watchTheme(doc = document) {
    if (!doc.body.classList.contains('quarto-dark') && isDark(doc.body)) doc.body.classList.add('qpyodide-dark')
    const observer = new MutationObserver(() => {
      const theme = qpyodide.monacoTheme(doc.body)
      for (const editor of qpyodide.editors) editor.updateOptions({ theme })
    })
    observer.observe(doc.body, { attributes: true, attributeFilter: ['class'] })
    return observer
  }
})()
