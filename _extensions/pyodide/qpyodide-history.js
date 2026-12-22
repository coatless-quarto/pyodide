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
      history.entries.push(`# Ran ${label} at ${date.toLocaleString()}\n${code}`)
    },

    format() {
      return history.entries.join('\n\n')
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
      dialog.appendChild(heading)

      if (history.entries.length) {
        const pre = document.createElement('pre')
        pre.className = 'qpyodide-history-code'
        pre.textContent = history.format()
        dialog.appendChild(pre)
      } else {
        const empty = document.createElement('p')
        empty.textContent = 'No code has been run yet.'
        dialog.appendChild(empty)
      }

      const actions = document.createElement('div')
      actions.className = 'qpyodide-dialog-actions'
      const download = document.createElement('button')
      download.type = 'button'
      download.className = 'btn btn-primary'
      download.textContent = 'Download .py'
      download.addEventListener('click', () => history.download())
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'btn btn-secondary'
      close.textContent = 'Close'
      close.addEventListener('click', () => {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
      })
      actions.append(download, close)
      dialog.appendChild(actions)

      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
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
