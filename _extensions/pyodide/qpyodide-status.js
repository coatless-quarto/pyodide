// quarto-pyodide status header: a "Pyodide Status" line in the title block
// that follows Python through download, startup and package installs.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  let settings = { showStartupMessage: true, showHeaderMessage: false, isolated: false }
  let text = null

  function place(content) {
    const header = document.getElementById('title-block-header') || document.getElementById('title-slide')
    if (header) {
      header.appendChild(content)
      return
    }
    const created = document.createElement('header')
    created.id = 'title-block-header'
    created.appendChild(content)
    const anchor = document.getElementById('qpyodide-monaco-editor-init')
    if (anchor) {
      anchor.after(created)
    } else {
      ;(document.querySelector('main') || document.body).prepend(created)
    }
  }

  function build() {
    if (text) return
    const meta = document.createElement('div')
    meta.className = 'quarto-title-meta'

    const area = document.createElement('div')
    area.id = 'qpyodide-status-message-area'

    const heading = document.createElement('div')
    heading.id = 'qpyodide-status-message-title'
    heading.className = 'quarto-title-meta-heading'
    heading.textContent = 'Pyodide Status'

    const body = document.createElement('div')
    body.id = 'qpyodide-status-message-body'
    body.className = 'quarto-title-meta-contents'

    text = document.createElement('p')
    text.id = 'qpyodide-status-message-text'
    text.setAttribute('aria-live', 'polite')
    body.appendChild(text)

    if (settings.showHeaderMessage) {
      const isolation = document.createElement('p')
      isolation.id = 'qpyodide-coop-coep-header'
      isolation.textContent = settings.isolated
        ? '🟢 Cross-origin isolated: Stop interrupts Python'
        : '🟡 Not cross-origin isolated: Stop restarts Python'
      body.appendChild(isolation)
    }

    area.append(heading, body)
    meta.appendChild(area)
    place(meta)
  }

  function show(message, spinner) {
    if (!text) return
    text.replaceChildren()
    if (spinner) {
      const icon = document.createElement('span')
      icon.className = 'qpyodide-icon-spinner'
      icon.setAttribute('aria-hidden', 'true')
      text.append(icon, ' ')
    }
    text.append(message)
  }

  qpyodide.status = {
    mount(options = {}) {
      settings = { ...settings, ...options }
      if (settings.showStartupMessage) build()
    },

    progress(message) {
      show(message, true)
    },

    ready(pythonVersion, failedPackages = []) {
      const ready = `🟢 Ready (Python ${pythonVersion})`
      show(failedPackages.length ? `${ready}. Couldn't install: ${failedPackages.join(', ')}` : ready, false)
    },

    // A reader who hid the startup message still needs to know why nothing runs.
    fatal(reason) {
      build()
      show(`🔴 Python couldn't start: ${reason}`, false)
    },
  }
})()
