// quarto-pyodide output renderer.
//
// Turns the events of one cell run (stream text, display bundles, errors) into
// DOM under the cell's output area. Text always goes in with textContent.
// HTML display output is inserted as HTML and its scripts are run, at the
// page's own trust level: it comes from code the page's author wrote or the
// reader typed into their own tab.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  // What `help()` found out, for qpyodide-help-pages.js to lay out.
  const HELP_MIME = 'application/vnd.qpyodide.help+json'

  // How long help waits for other results of its cell, which decide how it shows.
  const HELP_MS = 400

  const MIME_ORDER = [
    HELP_MIME,
    'text/html',
    'text/markdown',
    'text/latex',
    'image/svg+xml',
    'image/png',
    'image/jpeg',
    'text/plain',
  ]

  const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }

  const MARKED_URL = 'https://cdn.jsdelivr.net/npm/marked@18.4.2/lib/marked.esm.js'

  const DOWNLOAD_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">' +
    '<path d="M.5 9.9a.5.5 0 0 1 .5.5v2.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5a.5.5 0 0 1 1 0v2.5a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2v-2.5a.5.5 0 0 1 .5-.5"/>' +
    '<path d="M7.646 11.854a.5.5 0 0 0 .708 0l3-3a.5.5 0 0 0-.708-.708L8.5 10.293V1.5a.5.5 0 0 0-1 0v8.793L5.354 8.146a.5.5 0 1 0-.708.708z"/>' +
    '</svg>'

  /** The richest MIME type in a bundle that the page knows how to show. */
  qpyodide.pickMime = function pickMime(data) {
    return MIME_ORDER.find((mime) => data && typeof data[mime] === 'string') ?? null
  }

  let markedPromise = null

  /** Load marked the first time markdown output appears. */
  qpyodide.loadMarked = function loadMarked() {
    if (!markedPromise) {
      markedPromise = import(MARKED_URL).then((module) => module.marked)
      // A failed download is retried by the next markdown output.
      markedPromise.catch(() => {
        markedPromise = null
      })
    }
    return markedPromise
  }

  // UMD bundles such as plotly.js register with an AMD loader instead of
  // creating their global when `define.amd` is set, and Monaco's loader sets
  // it. Hide it while output scripts run. Nested calls share one save.
  let amdDepth = 0
  let savedAmd

  function hideAmd() {
    const define = globalThis.define
    if (amdDepth++ === 0 && typeof define === 'function') {
      savedAmd = define.amd
      define.amd = undefined
    }
  }

  function restoreAmd() {
    const define = globalThis.define
    if (--amdDepth === 0 && typeof define === 'function') {
      define.amd = savedAmd
      savedAmd = undefined
    }
  }

  /** For a loader that arrives late: hide it if output scripts are running. */
  qpyodide.noticeAmdLoader = function noticeAmdLoader() {
    const define = globalThis.define
    if (amdDepth === 0 || typeof define !== 'function' || !define.amd) return
    savedAmd = define.amd
    define.amd = undefined
  }

  /**
   * Run the scripts inside `root`. Scripts inserted with innerHTML never
   * execute, so each one is replaced by a fresh copy, in document order,
   * waiting for an external script to load (or fail) before the next.
   * `signal` aborts the rest when the output is cleared: a script waiting
   * to load may then never settle, and define.amd must come back regardless.
   */
  qpyodide.runScripts = async function runScripts(root, signal) {
    const scripts = Array.from(root.querySelectorAll('script'))
    if (scripts.length === 0) return
    const aborted = new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }))
    hideAmd()
    try {
      for (const original of scripts) {
        if (signal?.aborted || !root.isConnected) break
        const script = document.createElement('script')
        for (const attribute of Array.from(original.attributes)) {
          script.setAttribute(attribute.name, attribute.value)
        }
        script.textContent = original.textContent
        if (script.hasAttribute('src')) {
          const settled = new Promise((resolve) => {
            script.addEventListener('load', resolve, { once: true })
            script.addEventListener('error', resolve, { once: true })
          })
          original.replaceWith(script)
          await Promise.race([settled, aborted])
        } else {
          original.replaceWith(script)
        }
      }
    } finally {
      restoreAmd()
    }
  }

  /**
   * Browsers ignore `<style scoped>`, which pandas writes, and would apply the
   * style to every table on the page.
   */
  function scopeStyles(root) {
    for (const style of root.querySelectorAll('style[scoped]')) {
      style.textContent = `@scope { ${style.textContent} }`
    }
  }

  // Long column names such as flipper_length_mm set a column's width, so let
  // them break. Copied text stays as it was.
  function breakColumnNames(root) {
    for (const name of root.querySelectorAll('table.dataframe thead th')) {
      if (name.childElementCount > 0) continue
      const parts = name.textContent.split(/(?<=_)(?=[^_])/)
      name.replaceChildren(...parts.flatMap((part, i) => (i ? [document.createElement('wbr'), part] : [part])))
    }
  }

  function onWidth(element, signal, handler) {
    if (!globalThis.ResizeObserver) return
    const observer = new ResizeObserver(([entry]) => handler(entry.contentRect.width))
    observer.observe(element)
    signal?.addEventListener('abort', () => observer.disconnect(), { once: true })
  }

  /** Say which sides hide part of the content, until `signal` ends that, so that they can look like it. */
  qpyodide.markHiddenSides = function markHiddenSides(element, signal) {
    const mark = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element
      const hidden = scrollWidth - clientWidth
      element.classList.toggle('qpyodide-more-left', scrollLeft > 1)
      element.classList.toggle('qpyodide-more-right', hidden - scrollLeft > 1)
      // Lets keyboard users scroll it.
      if (hidden > 1) element.tabIndex = 0
      else element.removeAttribute('tabindex')
    }
    element.addEventListener('scroll', mark, { passive: true })
    onWidth(element, signal, mark)
  }

  // Charts measure their space when they are drawn and when the window
  // resizes. One drawn in a hidden tab has none, so say so once it shows.
  function resizeWhenShown(element, signal) {
    let before = null
    onWidth(element, signal, (width) => {
      if (before === 0 && width > 0) globalThis.dispatchEvent(new Event('resize'))
      before = width
    })
  }

  // MathJax reads \( \) and \[ \] by default but not single dollars, and
  // Quarto loads it unconfigured. Rewrite $...$ and $$...$$, keeping \$.
  function mathJaxDelimiters(tex) {
    return tex.replace(/\$\$([\s\S]+?)\$\$|\\\$|\$((?:\\.|[^$\\])+)\$/g, (match, display, inline) => {
      if (display !== undefined) return `\\[${display}\\]`
      if (inline !== undefined) return `\\(${inline}\\)`
      return match
    })
  }

  function base64Utf8(text) {
    const bytes = new TextEncoder().encode(text)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    }
    return btoa(binary)
  }

  function imageSource(mime, value) {
    const base64 = mime === 'image/svg+xml' ? base64Utf8(value) : value
    return `data:${mime};base64,${base64}`
  }

  function downloadImage(src, filename) {
    const link = document.createElement('a')
    link.setAttribute('href', src)
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  /** A figure with the image, a download button and the caption. */
  qpyodide.imageFigure = function imageFigure(src, metadata = {}, options = {}, label = 'figure', index = 1) {
    const figure = document.createElement('figure')
    figure.className = 'qpyodide-figure'

    const caption = options['fig-cap'] || ''
    const img = document.createElement('img')
    img.setAttribute('src', src)
    img.setAttribute('alt', options['fig-alt'] || caption || `Figure ${index} from ${label}`)
    const width = options['out-width'] || (metadata.width ? `${metadata.width}px` : '')
    if (width) img.style.width = width
    if (options['out-height']) img.style.height = options['out-height']
    // Browsers keep room of this shape until they have read the image.
    if (metadata.width && metadata.height) {
      img.width = metadata.width
      img.height = metadata.height
    }
    figure.appendChild(img)

    const mime = src.slice('data:'.length, src.indexOf(';'))
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'qpyodide-figure-download'
    button.setAttribute('aria-label', 'Download image')
    button.title = 'Download image'
    button.innerHTML = DOWNLOAD_ICON
    button.addEventListener('click', () => {
      downloadImage(src, `${label}-${index}.${IMAGE_EXTENSIONS[mime] || 'png'}`)
    })
    // Authors can leave the expanded view out of the page.
    if (options.context === 'interactive') figure.append(...(qpyodide.enlargeButton?.() ?? []))
    figure.appendChild(button)

    if (caption) {
      const figcaption = document.createElement('figcaption')
      figcaption.textContent = caption
      figure.appendChild(figcaption)
    }
    return figure
  }

  const isFalse = (value) => String(value) === 'false'

  // Change data frames as the `row-numbers` and `column-types` options say. Libraries
  // write their tables themselves, without the `types` of the columns, or like polars
  // with them in a second row of the header.
  function applyTableOptions(root, options, types) {
    for (const table of root.querySelectorAll('table:is(.dataframe, [id^="T_"])')) {
      const titles = [...(table.tHead?.rows ?? [])]
      if (!titles.length) continue
      const rows = [...table.tBodies].flatMap((body) => [...body.rows])
      const labels = (row) => row.querySelectorAll('th').length
      // Names stay, and so do numbers with a meaning, in an index of several levels.
      const counts = (row) => labels(row) === 1 && /^\s*(\d+|\.\.\.)\s*$/.test(row.cells[0].textContent)
      if (isFalse(options['row-numbers']) && rows.length && rows.every(counts)) {
        for (const row of [...titles, ...rows]) row.cells[0].remove()
      }

      const own = titles.find((row) => row.querySelector('td'))
      if (isFalse(options['column-types'])) own?.remove()
      if (String(options['column-types']) !== 'true' || own || !types?.length) continue
      const names = [...titles[0].cells]
      const before = rows.length ? labels(rows[0]) : Math.max(names.length - types.length, 0)
      const count = names.length - before
      // A wide table shows "..." for the columns in the middle.
      const gap = types.length > count ? names.findIndex((name) => name.textContent.trim() === '...') : names.length
      const line = table.tHead.insertRow()
      names.forEach((_, i) => {
        line.insertCell().textContent = (i < before || i === gap ? '' : types[i < gap ? i - before : types.length - names.length + i]) ?? ''
      })
    }
  }

  class OutputRenderer {
    constructor(
      container,
      options = {},
      {
        schedule = (fn) => requestAnimationFrame(fn),
        loadMarked = qpyodide.loadMarked,
        maxLines = 5000,
        maxChars = 1000000,
        maxDisplays = 1000,
      } = {},
    ) {
      this.container = container
      this.options = options
      this.schedule = schedule
      this.loadMarked = loadMarked
      this.maxLines = maxLines
      this.maxChars = maxChars
      this.maxDisplays = maxDisplays

      this.hidden = options.results === 'hide' || isFalse(options.output)
      this.hideStderr = isFalse(options.message)
      this.asis = options.results === 'asis' || options.output === 'asis'
      this.comment = options.comment || ''
      // Called when something shows up between two events of a run, and for changes later on.
      this.onLate = null
      this.reset()
    }

    reset() {
      this.pending = []
      this.scheduled = false
      this.current = null
      this.lines = 0
      this.chars = 0
      this.truncated = false
      this.droppedLines = 0
      this.droppedPartial = false
      this.truncationNote = null
      this.atLineStart = true
      this.imageCount = 0
      this.displays = 0
      this.droppedDisplays = 0
      this.displayNote = null
      this.inputLine = null
      clearTimeout(this.help?.timer)
      this.help = null
      // Scripts still running from the previous output stop with it.
      this.scriptsAbort?.abort()
      this.scriptsAbort = new AbortController()
      this.scripts = Promise.resolve()
    }

    clear() {
      this.container.replaceChildren()
      this.reset()
    }

    stream(name, text) {
      if (this.hidden || (name === 'stderr' && this.hideStderr) || !text) return
      this.pending.push([name, text])
      if (!this.scheduled) {
        this.scheduled = true
        this.schedule(() => this.flush())
      }
    }

    flush() {
      this.scheduled = false
      const pending = this.pending
      this.pending = []
      for (const [name, text] of pending) this.appendStream(name, text)
    }

    display(data, metadata = {}) {
      if (this.hidden) return Promise.resolve()
      this.flush()
      this.current = null

      const mime = qpyodide.pickMime(data)
      if (mime === null) return Promise.resolve()
      // A loop of display() calls gets the same kind of cap as printing.
      if (this.displays >= this.maxDisplays) {
        this.droppedDisplays += 1
        if (!this.displayNote) this.displayNote = this.append('div', 'qpyodide-output-truncated')
        const count = this.droppedDisplays
        this.displayNote.textContent = `Output truncated: ${count} more ${count === 1 ? 'output' : 'outputs'} not shown.`
        return Promise.resolve()
      }
      this.displays += 1
      const value = data[mime]

      switch (mime) {
        case HELP_MIME: {
          this.drawHelp()
          this.help = {
            content: JSON.parse(value),
            node: null,
            timer: setTimeout(() => {
              this.drawHelp()
              this.onLate?.()
            }, HELP_MS),
          }
          return Promise.resolve()
        }
        case 'text/html': {
          const element = this.append('div', 'qpyodide-output-html')
          element.innerHTML = value
          scopeStyles(element)
          applyTableOptions(element, this.options, metadata['text/html']?.types)
          breakColumnNames(element)
          // Scripts from successive outputs run in the order they arrived.
          const { signal } = this.scriptsAbort
          if (element.querySelector('script')) resizeWhenShown(element, signal)
          if (element.querySelector('table')) qpyodide.markHiddenSides(element, signal)
          this.scripts = this.scripts.then(() => qpyodide.runScripts(element, signal))
          return this.scripts
        }
        case 'text/markdown': {
          const element = this.append('div', 'qpyodide-output-markdown')
          return Promise.resolve()
            .then(() => this.loadMarked())
            .then(
              (marked) => {
                element.innerHTML = marked.parse(value)
              },
              () => {
                element.textContent = value
              },
            )
        }
        case 'text/latex': {
          const element = this.append('div', 'qpyodide-output-latex')
          element.textContent = value
          const mathjax = globalThis.MathJax
          if (mathjax && typeof mathjax.typesetPromise === 'function') {
            element.textContent = mathJaxDelimiters(value)
            return mathjax.typesetPromise([element]).catch(() => {})
          }
          return Promise.resolve()
        }
        case 'image/svg+xml':
        case 'image/png':
        case 'image/jpeg': {
          this.imageCount += 1
          const figure = qpyodide.imageFigure(
            imageSource(mime, value),
            metadata,
            this.options,
            this.options.label || 'figure',
            this.imageCount,
          )
          this.add(figure)
          return Promise.resolve()
        }
        default: {
          const element = this.append('pre', 'qpyodide-output-text')
          const { text, note } = this.limitText(String(value))
          element.textContent = text
          if (note) this.append('div', 'qpyodide-output-truncated').textContent = note
          return Promise.resolve()
        }
      }
    }

    /** Cut one plain-text value to the output limits; say what was left out. */
    limitText(value) {
      let cut = Math.min(value.length, this.maxChars)
      let lines = 0
      for (let i = 0; i < cut; i++) {
        if (value.charCodeAt(i) === 10 && ++lines === this.maxLines) {
          cut = i + 1
          break
        }
      }
      const dropped = value.slice(cut)
      if (!dropped) return { text: value, note: null }
      let newlines = 0
      for (let i = 0; i < dropped.length; i++) {
        if (dropped.charCodeAt(i) === 10) newlines += 1
      }
      const [count, unit] = newlines === 0
        ? [dropped.length, 'character']
        : [newlines + (dropped.endsWith('\n') ? 0 : 1), 'line']
      const plural = count === 1 ? unit : `${unit}s`
      return {
        text: value.slice(0, cut),
        note: `Output truncated: ${count.toLocaleString('en-US')} more ${plural} not shown.`,
      }
    }

    /**
     * Show `prompt` with a text box. Enter calls `onAnswer` with the text and
     * leaves prompt and answer in the output, as a terminal does. Returns the
     * element that asks.
     */
    input(prompt, onAnswer, { focus = false } = {}) {
      this.flush()
      this.current = null
      this.endInput()
      this.atLineStart = true
      const line = this.append('div', 'qpyodide-output-input')
      const form = document.createElement('form')
      const label = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'text'
      box.id = `${this.container.id || 'qpyodide-output'}-input`
      box.autocomplete = 'off'
      box.spellcheck = false
      box.setAttribute('autocapitalize', 'off')
      if (!prompt.trim()) box.setAttribute('aria-label', 'Input for Python')
      label.htmlFor = box.id
      label.textContent = prompt
      const button = document.createElement('button')
      button.type = 'submit'
      button.textContent = 'Enter'
      const field = document.createElement('div')
      field.className = 'qpyodide-output-input-field'
      field.append(box, button)
      form.append(label, field)
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        const text = box.value
        this.endInput(text)
        onAnswer(text)
      })
      line.appendChild(form)
      this.inputLine = { line, prompt }
      if (focus) box.focus({ preventScroll: true })
      return line
    }

    /** Replace the text box, if there is one, with what was asked and answered. */
    endInput(text = '') {
      if (!this.inputLine) return
      const { line, prompt } = this.inputLine
      this.inputLine = null
      if (this.hidden) line.remove()
      else {
        const answer = document.createElement('span')
        answer.className = 'qpyodide-output-input-answer'
        answer.textContent = text
        line.replaceChildren(prompt, answer)
      }
    }

    error(error) {
      this.flush()
      this.current = null
      const box = this.append('div', 'qpyodide-output-error')
      if (error.interrupted) {
        box.textContent = error.message
      } else if (error.traceback) {
        const pre = document.createElement('pre')
        pre.textContent = error.traceback
        box.appendChild(pre)
      } else if (error.name === 'StartupError') {
        box.textContent = `Python couldn't start: ${error.message}`
      } else if (error.name && error.name !== 'Error') {
        box.textContent = `${error.name}: ${error.message}`
      } else {
        box.textContent = error.message
      }
    }

    notice(text) {
      this.flush()
      this.current = null
      this.append('div', 'qpyodide-output-notice').textContent = text
    }

    // ---------------------------------------------------------------------

    append(tag, className) {
      const element = document.createElement(tag)
      element.className = className
      this.add(element)
      return element
    }

    add(node) {
      this.drawHelp()
      this.container.appendChild(node)
    }

    /** Show help that waits as one line, or open it if the run is over and there is nothing else. */
    drawHelp({ open = false } = {}) {
      const { help } = this
      if (!help || (help.node && !open)) return
      clearTimeout(help.timer)
      const slide = Boolean(this.container.closest('.reveal .slides'))
      // Phones show a deck as one long page, where help would take too much of it.
      const window = slide && (!open || Boolean(document.querySelector('.reveal-scroll')))
      const node = qpyodide.helpPage(help.content, { open, slide, window, onToggle: () => this.onLate?.() })
      if (help.node) help.node.replaceWith(node)
      else this.container.appendChild(node)
      help.node = node
    }

    /** The run is over. */
    finish() {
      const [only, more] = this.container.children
      this.drawHelp({ open: !more && (!only || only === this.help?.node) })
      this.help = null
    }

    addComment(text) {
      if (!this.comment) return text
      const parts = text.split('\n')
      let out = ''
      parts.forEach((part, index) => {
        if (index > 0) {
          out += '\n'
          this.atLineStart = true
        }
        if (part !== '' || index < parts.length - 1) {
          if (this.atLineStart) out += this.comment
          this.atLineStart = false
        }
        out += part
      })
      return out
    }

    appendStream(name, text) {
      if (name === 'stdout' && !this.asis) text = this.addComment(text)
      if (this.truncated) {
        this.drop(text)
        return
      }

      let cut = Math.min(text.length, this.maxChars - this.chars)
      let newlines = 0
      for (let i = 0; i < cut; i++) {
        if (text.charCodeAt(i) === 10 && ++newlines === this.maxLines - this.lines) {
          cut = i + 1
          break
        }
      }
      const kept = text.slice(0, cut)
      const dropped = text.slice(cut)

      if (kept) {
        this.lines += newlines
        this.chars += kept.length
        this.write(name, kept)
      }
      if (dropped) {
        this.truncated = true
        this.drop(dropped)
      }
    }

    write(name, text) {
      const asis = name === 'stdout' && this.asis
      if (!this.current || this.current.name !== name) {
        const element = asis
          ? this.append('div', 'qpyodide-output-asis')
          : this.append('pre', `qpyodide-output-${name}`)
        this.current = { name, element, html: '' }
      }
      if (asis) {
        this.current.html += text
        this.current.element.innerHTML = this.current.html
      } else {
        this.current.element.appendChild(document.createTextNode(text))
      }
    }

    drop(text) {
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) this.droppedLines += 1
      }
      this.droppedPartial = text.charCodeAt(text.length - 1) !== 10
      const count = this.droppedLines + (this.droppedPartial ? 1 : 0)
      if (!this.truncationNote) {
        this.truncationNote = this.append('div', 'qpyodide-output-truncated')
        this.current = null
      }
      this.truncationNote.textContent = `Output truncated: ${count} more ${count === 1 ? 'line' : 'lines'} not shown.`
    }
  }

  qpyodide.OutputRenderer = OutputRenderer
})()
