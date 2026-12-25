// quarto-pyodide status: follows Python through download, startup and package
// installs. On slides it is a message in the corner, whichever slide is showing.
// Elsewhere it is a line in the title block, which pages with a Python panel
// leave out unless the author asks, as the panel already says the same.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  let settings = { showStartupMessage: true, showHeaderMessage: false, isolated: false }
  let text = null
  // The message in the corner, on slides.
  let toast = null

  // Opens the tools in the menu of a deck that has them.
  let openTools = null

  // Long enough to read that Python is ready, and where the tools are.
  const READY_MS = 6000

  function button(label, onClick) {
    const node = document.createElement('button')
    node.type = 'button'
    node.textContent = label
    node.addEventListener('click', onClick)
    return node
  }

  /** The messages in the corner of the deck. quarto-webr adds its own to them. */
  function corner(deck) {
    let messages = deck.querySelector(':scope > .quarto-startup-messages')
    if (!messages) {
      messages = document.createElement('div')
      messages.className = 'quarto-startup-messages'
      deck.append(messages)
    }
    return messages
  }

  class Toast {
    constructor(deck, lines) {
      this.timer = null
      this.starting = false
      this.waiting = false
      this.ready = false
      this.needless = false
      this.hint = null
      this.root = document.createElement('div')
      this.root.className = 'qpyodide-toast'

      this.detail = document.createElement('p')
      this.detail.setAttribute('aria-live', 'polite')
      this.detail.hidden = true

      this.body = document.createElement('div')
      const [headline, ...rest] = lines
      this.body.append(headline, this.detail, ...rest)

      const closer = button('×', () => this.hide())
      closer.setAttribute('aria-label', 'Close')

      // Slides move on at the space bar, and would leave the button unpressed.
      this.root.addEventListener('keydown', (event) => {
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
      })

      this.root.append(this.body, closer)
      corner(deck).append(this.root)
    }

    addHint() {
      this.hint = document.createElement('p')
      this.hint.className = 'qpyodide-toast-hint'
      const { open, before, place } = openTools
      const link = button(place, (event) => {
        // Tools that close on a click elsewhere would close again.
        event.stopPropagation()
        this.hide()
        open()
      })
      this.hint.append('Find variables, history and restart ', before, link, '.')
      this.body.append(this.hint)
    }

    /** Once closed, it stays away until Python starts anew or there is a `problem`. */
    update(phase, detail, problem) {
      clearTimeout(this.timer)
      this.detail.textContent = detail
      this.detail.hidden = !detail
      const starting = phase === 'starting'
      if (problem || (starting && !this.starting)) {
        // The reader has seen it, or has something more important to read.
        if (problem || (this.root.hidden && !this.waiting)) this.hint?.remove()
        this.root.hidden = false
        // The run that made Python load says so before Python starts to.
        if (!this.waiting) this.needless = false
      }
      this.starting = starting
      this.waiting = phase === 'idle'
      // Nothing happens until the reader runs something.
      if (this.waiting) this.root.hidden = true
      this.ready = !starting && !problem && !this.waiting
      if (this.ready) this.leave()
    }

    /** The reader knows that code can run, and the message would cover the output. */
    dismiss() {
      this.needless = true
      if (this.ready) this.hide()
    }

    /** Go away in a moment, but not from under the reader's pointer. */
    leave() {
      if (this.needless) {
        this.hide()
        return
      }
      this.timer = setTimeout(() => {
        if (this.root.matches(':hover, :focus-within')) this.leave()
        else this.hide()
      }, READY_MS)
    }

    hide() {
      clearTimeout(this.timer)
      this.root.hidden = true
      // Otherwise the next key would still be for its button.
      if (this.root.contains(document.activeElement)) document.activeElement.blur()
    }
  }

  function place(content) {
    const header = document.getElementById('title-block-header')
    if (header) {
      header.appendChild(content)
      return
    }
    const created = document.createElement('header')
    created.id = 'title-block-header'
    created.appendChild(content)
    ;(document.querySelector('main') || document.body).prepend(created)
  }

  function build() {
    if (text) return
    text = document.createElement('p')
    text.id = 'qpyodide-status-message-text'
    text.setAttribute('aria-live', 'polite')
    const lines = [text]

    if (settings.showHeaderMessage) {
      const isolation = document.createElement('p')
      isolation.id = 'qpyodide-coop-coep-header'
      isolation.textContent = settings.isolated
        ? 'Cross-origin isolated: Stop interrupts Python'
        : 'Not cross-origin isolated: Stop restarts Python'
      lines.push(isolation)
    }

    const deck = document.querySelector('.reveal > .slides')?.parentElement
    if (!deck) {
      buildLine(lines)
      return
    }
    toast = new Toast(deck, lines)
    if (openTools) toast.addHint()
  }

  function buildLine(lines) {
    const meta = document.createElement('div')
    meta.className = 'quarto-title-meta'

    const area = document.createElement('div')
    area.id = 'qpyodide-status-message-area'

    const heading = document.createElement('div')
    heading.id = 'qpyodide-status-message-title'
    heading.className = 'quarto-title-meta-heading'
    heading.textContent = 'Python'

    const body = document.createElement('div')
    body.id = 'qpyodide-status-message-body'
    body.className = 'quarto-title-meta-contents'
    body.append(...lines)

    area.append(heading, body)
    meta.appendChild(area)
    place(meta)
  }

  /**
   * `phase` colours the dot, as in the panel. The title block has one `line`.
   * Slides have a `headline` with a `detail` below it, and keep showing a
   * `problem`.
   */
  function show(phase, line, { headline, detail = '', problem = false }) {
    if (!text) return
    const mark = document.createElement('span')
    mark.className = 'qpyodide-mark'
    mark.setAttribute('aria-hidden', 'true')
    text.dataset.phase = phase
    text.replaceChildren(mark, ' ', toast ? headline : line)
    toast?.update(phase, detail, problem)
  }

  qpyodide.status = {
    mount(options = {}) {
      settings = { ...settings, ...options }
      if (settings.showStartupMessage) build()
    },

    /** Slides say where their tools are, which `open` opens. */
    offerTools(open, before = 'in the ', place = 'menu under Tools') {
      openTools = { open, before, place }
      toast?.addHint()
    },

    waiting() {
      const line = 'Loads when you run code'
      show('idle', line, { headline: line })
    },

    progress(message) {
      const [headline, ...rest] = message.split('. ')
      show('starting', message, { headline, detail: rest.join('. ') })
    },

    ready(pythonVersion, failedPackages = []) {
      const missing = failedPackages.length ? `Couldn't install: ${failedPackages.join(', ')}` : ''
      const line = `Ready (version ${pythonVersion})`
      show('ready', missing ? `${line}. ${missing}` : line, { headline: 'Python is ready', detail: missing, problem: Boolean(missing) })
    },

    /** The reader runs a cell. */
    runStarted() {
      toast?.dismiss()
    },

    // A page that hides the status still needs to know why nothing runs.
    fatal(reason) {
      build()
      show('failed', `Couldn't start: ${reason}`, { headline: "Python couldn't start", detail: reason, problem: true })
    },
  }
})()
