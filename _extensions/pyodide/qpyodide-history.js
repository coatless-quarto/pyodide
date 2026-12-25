// quarto-pyodide history: a log of every run, viewable in a dialog and
// downloadable as a .py file.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const pad = (n) => String(n).padStart(2, '0')

  function stamp(date) {
    return [
      date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate()),
      pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds()),
    ].join('-')
  }

  // Monaco token types that get a colour, named after their first part.
  const COLOURED = new Set(['keyword', 'string', 'comment', 'number', 'tag'])

  /**
   * Colour the code in `pre` as the cell editors do. Only wraps the text in
   * spans, so it still copies exactly. Without Monaco the code stays plain.
   */
  async function colourCode(pre, code) {
    try {
      const { editor } = await qpyodide.loadMonaco()
      // `tokenize` needs the Python grammar, which `colorize` waits for.
      await editor.colorize('', 'python', {})
      const lines = code.split('\n')
      const parts = editor.tokenize(code, 'python').flatMap((tokens, n) => {
        const line = lines[n]
        const spans = tokens.map(({ offset, type }, i) => {
          const text = line.slice(offset, tokens[i + 1]?.offset)
          const kind = type.split('.')[0]
          if (!COLOURED.has(kind)) return text
          const span = document.createElement('span')
          span.className = `qpyodide-code-${kind}`
          span.textContent = text
          return span
        })
        return n ? ['\n', ...spans] : spans
      })
      pre.replaceChildren(...parts)
    } catch {
      pre.textContent = code
    }
  }

  /** What to call a cell: its label, or "cell 3" if the author gave it none. */
  qpyodide.cellName = (label) => label.replace(/^unnamed-chunk-(\d+)$/, 'cell $1')

  // Setup and output cells run by themselves, which the numbers leave out.
  const UNNUMBERED = { setup: 'Setup', output: 'Output' }

  // Stands in for the code of cells with `history: false`.
  const HIDDEN = 'The code of this cell is hidden.'

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  /** The same number the cell shows next to its Run button. */
  function numberElement({ number, context }) {
    const node = element('span', 'qpyodide-run-number')
    if (number) node.append(element('span', 'qpyodide-visually-hidden', 'Run '), `[${number}]`)
    else {
      node.classList.add('qpyodide-history-context')
      node.append(UNNUMBERED[context] ?? '')
    }
    return node
  }

  function timeElement(date) {
    const time = element('time', '', date.toLocaleTimeString())
    time.dateTime = date.toISOString()
    time.title = date.toLocaleString()
    return time
  }

  function copyButton({ number, code }) {
    const button = element('button', 'qpyodide-button qpyodide-button-copy')
    button.type = 'button'
    button.title = 'Copy code'
    button.setAttribute('aria-label', number ? `Copy the code of run ${number}` : 'Copy code')
    const show = (icon) => button.replaceChildren(qpyodide.icon(icon))
    show('copy')
    let timer = null
    button.addEventListener('click', () => {
      navigator.clipboard?.writeText(code).then(() => {
        show('check')
        clearTimeout(timer)
        timer = setTimeout(show, 2000, 'copy')
      }, () => {})
    })
    return button
  }

  /**
   * A button that puts the code of a run back into its cell. Runs of only a part of
   * the code have none, as the rest would be gone.
   */
  function reuseButton({ target, code, hidden, part, number }) {
    const cell = target && !hidden && !part && qpyodide.page?.cells.find((each) => each.element?.id === target)
    if (!cell || !cell.takesCode) return []
    const button = element('button', 'qpyodide-button qpyodide-button-reuse')
    button.type = 'button'
    button.title = `Put this code back into “${qpyodide.cellName(cell.label)}”`
    button.setAttribute('aria-label', `Reuse the code of run ${number}`)
    button.append(qpyodide.icon('reply'), element('span', '', 'Reuse'))
    button.addEventListener('click', () => {
      dialog.close()
      qpyodide.expandedView?.follow(cell.id)
      cell.replaceCode(code)
    })
    return [button]
  }

  function showResult(run, { result }) {
    const status = run.querySelector('.qpyodide-cell-status')
    if (!result) {
      status.textContent = 'Running'
      return
    }
    const outcome = qpyodide.describeResult(result)
    run.dataset.phase = outcome.phase
    qpyodide.fillStatus(status, outcome)
  }

  /** One entry in the dialog: what ran and how it went, above its code. */
  function entryElement(entry) {
    if (entry.restart) {
      const line = element('div', 'qpyodide-history-restart', 'Python restarted ')
      line.append(timeElement(entry.date))
      return line
    }
    const run = element('section', 'qpyodide-history-run')
    const header = element('header')
    const name = element('span', 'qpyodide-history-label')
    if (entry.target && document.getElementById(entry.target)) {
      const link = element('a', '', qpyodide.cellName(entry.label))
      link.href = `#${entry.target}`
      link.title = 'Go to this cell'
      link.addEventListener('click', (event) => {
        dialog.close()
        const cell = qpyodide.page?.cells.find((each) => each.element?.id === entry.target)
        if (cell && qpyodide.expandedView?.follow(cell.id)) event.preventDefault()
      })
      name.append(link)
    } else {
      name.append(qpyodide.cellName(entry.label))
    }
    header.append(numberElement(entry), name, element('span', 'qpyodide-cell-status'), timeElement(entry.date))
    if (entry.hidden) {
      run.append(header, element('p', 'qpyodide-history-hidden', HIDDEN))
    } else {
      const pre = element('pre', '', entry.code)
      colourCode(pre, entry.code)
      qpyodide.markHiddenSides(pre)
      header.append(...reuseButton(entry), copyButton(entry))
      run.append(header, pre)
    }
    showResult(run, entry)
    return run
  }

  // The window, from the first time it opens.
  let dialog = null

  // What the open dialog shows for each entry.
  const shown = new Map()

  /** Add an entry to the open dialog. */
  function show(entry) {
    const list = dialog.element.querySelector('.qpyodide-history-list')
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40
    const node = entryElement(entry)
    shown.set(entry, node)
    list.append(node)
    // Keep following the latest run, unless the reader has scrolled up.
    if (atEnd) list.scrollTop = list.scrollHeight
    const count = history.runs.length
    dialog.heading.replaceChildren('Python history ', element('small', '', count === 1 ? '1 run' : `${count} runs`))
  }

  function add(entry) {
    history.entries.push(entry)
    if (shown.size) show(entry)
    return entry
  }

  const history = {
    entries: [],

    /** Every run, without the restarts between them. */
    get runs() {
      return history.entries.filter((entry) => !entry.restart)
    },

    /**
     * Add a run that has just started. `target` is the id of its cell on the page, and
     * `part` says that it was only some of the cell's code. The code of a `hidden` one
     * isn't kept.
     */
    log(label, code, { date = new Date(), number = null, context = 'interactive', target = null, hidden = false, part = false } = {}) {
      return add({ label, code: hidden ? '' : code, hidden, part, date, number, context, target, result: null })
    },

    /** Let a run take the place of the one before, as while a slider moves. */
    again(entry, code) {
      Object.assign(entry, { code: entry.hidden ? '' : code, date: new Date(), result: null })
      const node = shown.get(entry)
      if (node) {
        shown.set(entry, entryElement(entry))
        node.replaceWith(shown.get(entry))
      }
      return entry
    },

    /** Say how a run went once it is over. */
    finish(entry, result) {
      entry.result = result
      if (shown.has(entry)) showResult(shown.get(entry), entry)
    },

    /** Variables are gone and the numbers start again from here. */
    restarted(date = new Date()) {
      const last = history.entries.at(-1)
      if (last && !last.restart) add({ restart: true, date })
    },

    /** Every run as Python. Editors show what follows each "# %%" as a cell. */
    format() {
      const parts = history.entries.map(({ restart, label, code, hidden, date, number, context, result }) => {
        const at = date.toLocaleString()
        if (restart) return `# %% Python restarted, ${at}`
        const kind = number ? `Run ${number}` : UNNUMBERED[context] ?? 'Run'
        const end = result?.stopped ? ', stopped' : result?.error ? ', ended with an error' : ''
        return `# %% ${kind}: ${qpyodide.cellName(label)}, ${at}${end}\n${hidden ? `# ${HIDDEN}` : code}`
      })
      return `${parts.join('\n\n')}\n`
    },

    fileName(title, date) {
      return `python-history-${String(title).replace(/[\\/:*?!"<>| ]/g, '-')}-${stamp(date)}.py`
    },

    download() {
      const url = URL.createObjectURL(new Blob([history.format()], { type: 'text/x-python' }))
      const anchor = document.createElement('a')
      anchor.setAttribute('href', url)
      anchor.download = history.fileName(document.title || 'page', new Date())
      anchor.style.display = 'none'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    },

    openDialog() {
      if (!dialog) {
        dialog = new qpyodide.Dialog('qpyodide-history-dialog', 'Python history')
        dialog.onClose = () => shown.clear()
      }
      shown.clear()
      const list = element('div', 'qpyodide-history-list')
      dialog.element.replaceChildren(dialog.header, list)
      if (history.runs.length) {
        // Lets keyboard users scroll it.
        list.tabIndex = 0
        list.setAttribute('role', 'region')
        list.setAttribute('aria-labelledby', dialog.heading.id)
        for (const entry of history.entries) show(entry)
      } else {
        list.append(element('p', '', 'No code has been run yet.'))
      }

      const download = element('button', 'qpyodide-button qpyodide-dialog-action')
      download.type = 'button'
      download.title = 'Download all of this code as a Python file'
      download.append(qpyodide.icon('download'), 'Download .py')
      download.addEventListener('click', () => history.download())
      dialog.header.replaceChildren(dialog.heading, ...(history.runs.length ? [download] : []), dialog.closer)
      dialog.open()
      // The latest run is what people usually come for.
      list.scrollTop = list.scrollHeight
      return dialog.element
    },
  }

  qpyodide.history = history
})()
