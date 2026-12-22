// quarto-pyodide history: a log of every run, viewable in a dialog and
// downloadable as a .py file, plus the "Restart Python" link.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const pad = (n) => String(n).padStart(2, '0')

  function stamp(date) {
    return [
      date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate()),
      pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds()),
    ].join('-')
  }

  function isRevealJS() {
    return document.querySelector('.reveal .slides') !== null
  }

  function link(id, iconClass, label, onClick) {
    const anchor = document.createElement('a')
    anchor.href = '#'
    anchor.id = id
    const icon = document.createElement('i')
    icon.className = `bi ${iconClass}`
    icon.setAttribute('aria-hidden', 'true')
    anchor.append(icon, ` ${label}`)
    anchor.addEventListener('click', (event) => {
      event.preventDefault()
      onClick()
    })
    return anchor
  }

  function marginSidebar() {
    let sidebar = document.getElementById('quarto-margin-sidebar')
    if (sidebar) return sidebar
    sidebar = document.createElement('div')
    sidebar.id = 'quarto-margin-sidebar'
    sidebar.className = 'sidebar margin-sidebar'
    sidebar.style.top = '0px'
    sidebar.style.maxHeight = 'calc(0px + 100vh)'
    const content = document.getElementById('quarto-document-content')
    if (content) {
      // A full-width page would run its text underneath the links.
      if (content.classList.contains('column-page')) content.classList.replace('column-page', 'column-page-left')
      content.before(sidebar)
    } else {
      document.body.appendChild(sidebar)
    }
    return sidebar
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

  /** One run in the dialog: the cell and time above its code. */
  function runElement({ label, code, date }) {
    const run = document.createElement('section')
    run.className = 'qpyodide-history-run'
    const header = document.createElement('header')
    const name = document.createElement('span')
    name.className = 'qpyodide-history-label'
    name.textContent = label
    const time = document.createElement('time')
    time.dateTime = date.toISOString()
    time.title = date.toLocaleString()
    time.textContent = date.toLocaleTimeString()
    header.append(name, time)
    const pre = document.createElement('pre')
    pre.textContent = code
    colourCode(pre, code)
    run.append(header, pre)
    return run
  }

  function addToRevealMenu(links) {
    const list = document.querySelector('div[data-panel="Custom0"] > ul.slide-menu-items')
    if (!list) return
    const last = list.querySelector('li.slide-tool-item:last-child')
    let next = last ? parseInt(last.dataset.item, 10) + 1 : 0
    for (const anchor of links) {
      const item = document.createElement('li')
      item.className = 'slide-tool-item'
      item.dataset.item = String(next++)
      const kbd = document.createElement('kbd')
      kbd.textContent = ' '
      anchor.prepend(kbd)
      item.appendChild(anchor)
      list.appendChild(item)
    }
  }

  const history = {
    entries: [],

    log(label, code, date = new Date()) {
      history.entries.push({ label, code, date })
    },

    format() {
      return history.entries
        .map(({ label, code, date }) => `# Ran ${label} at ${date.toLocaleString()}\n${code}`)
        .join('\n\n')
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
      let dialog = document.getElementById('qpyodide-history-dialog')
      if (!dialog) {
        dialog = document.createElement('dialog')
        dialog.id = 'qpyodide-history-dialog'
        dialog.className = 'qpyodide-dialog'
        dialog.setAttribute('aria-labelledby', 'qpyodide-history-dialog-title')
        document.body.appendChild(dialog)
      }
      dialog.replaceChildren()

      const heading = document.createElement('h2')
      heading.id = 'qpyodide-history-dialog-title'
      heading.textContent = 'Python history'

      const list = document.createElement('div')
      list.className = 'qpyodide-history-list'
      list.append(...history.entries.map(runElement))
      if (history.entries.length) {
        // Lets keyboard users scroll it.
        list.tabIndex = 0
        list.setAttribute('role', 'region')
        list.setAttribute('aria-labelledby', heading.id)
      } else {
        const empty = document.createElement('p')
        empty.textContent = 'No code has been run yet.'
        list.append(empty)
      }
      dialog.append(heading, list)

      const actions = document.createElement('div')
      actions.className = 'qpyodide-dialog-actions'
      const download = document.createElement('button')
      download.type = 'button'
      download.className = 'btn btn-primary'
      download.textContent = 'Download .py'
      download.disabled = !history.entries.length
      download.addEventListener('click', () => history.download())
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'btn btn-secondary'
      close.textContent = 'Close'
      // Otherwise the list, which comes first, opens with a focus ring.
      close.autofocus = true
      close.addEventListener('click', () => {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
      })
      actions.append(download, close)
      dialog.appendChild(actions)

      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
      // The latest run is what people usually come for.
      list.scrollTop = list.scrollHeight
      return dialog
    },

    mountLinks({ onRestart }) {
      const links = () => [
        link('qpyodide-history-link', 'bi-file-code', 'View Python history', () => history.openDialog()),
        link('qpyodide-restart-link', 'bi-arrow-clockwise', 'Restart Python', () => onRestart()),
      ]

      if (isRevealJS()) {
        const Reveal = globalThis.Reveal
        const add = () => addToRevealMenu(links())
        if (Reveal && typeof Reveal.isReady === 'function' && !Reveal.isReady()) {
          Reveal.on('ready', add)
        } else {
          add()
        }
        return
      }

      const container = document.createElement('div')
      container.className = 'quarto-code-links qpyodide-code-links'
      const heading = document.createElement('h2')
      heading.textContent = 'Python'
      const list = document.createElement('ul')
      for (const anchor of links()) {
        const item = document.createElement('li')
        item.appendChild(anchor)
        list.appendChild(item)
      }
      container.append(heading, list)
      marginSidebar().appendChild(container)
    },
  }

  qpyodide.history = history
})()
