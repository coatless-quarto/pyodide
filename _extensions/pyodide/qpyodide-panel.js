// quarto-pyodide panel: what Python is doing across the whole page, with the
// controls that act on every cell. It sits in the right margin, or behind a
// button in the corner if the author prefers or the screen has no margin, and
// marks each section's cells in the table of contents. Slides get the controls
// in the tools menu.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const BUSY = ['installing', 'running', 'waiting']

  // Don't show the page as busy for cells that finish at once.
  const BUSY_DELAY_MS = 400

  // Marks in the table of contents, most urgent first.
  const MARKS = {
    waiting: 'Waiting for your answer',
    running: 'Running',
    queued: 'Queued',
    error: 'Error',
    done: 'Done',
  }

  /** What to call a cell: its label, or "cell 3" if the author gave it none. */
  const nameOf = (cell) => cell.label.replace(/^unnamed-chunk-(\d+)$/, 'cell $1')

  const plural = (count, word) => `${count} ${count === 1 ? word : `${word}s`}`

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  /** An action that looks like the links Quarto puts in the margin. */
  function link(id, iconClass, label, onClick) {
    const anchor = element('a')
    anchor.href = '#'
    anchor.id = id
    anchor.setAttribute('role', 'button')
    const icon = element('i', `bi ${iconClass}`)
    icon.setAttribute('aria-hidden', 'true')
    anchor.append(icon, label)
    anchor.addEventListener('click', (event) => {
      event.preventDefault()
      onClick()
    })
    // Buttons answer to the space bar, which scrolls the page from a link.
    anchor.addEventListener('keydown', (event) => {
      if (event.key !== ' ') return
      event.preventDefault()
      anchor.click()
    })
    return anchor
  }

  function marginSidebar() {
    let sidebar = document.getElementById('quarto-margin-sidebar')
    if (sidebar) return sidebar
    sidebar = element('div', 'sidebar margin-sidebar')
    sidebar.id = 'quarto-margin-sidebar'
    sidebar.style.top = '0px'
    sidebar.style.maxHeight = 'calc(0px + 100vh)'
    const content = document.getElementById('quarto-document-content')
    if (content) {
      // A full-width page would run its text underneath the panel, and Quarto
      // folds the margin away as long as anything reaches into it.
      for (const wide of document.querySelectorAll('main.column-page, #title-block-header .column-page')) {
        wide.classList.replace('column-page', 'column-page-left')
      }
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
      const item = element('li', 'slide-tool-item')
      item.dataset.item = String(next++)
      anchor.prepend(element('kbd', '', ' '))
      anchor.lastChild.before(' ')
      item.appendChild(anchor)
      list.appendChild(item)
    }
  }

  /**
   * The controls, and what Python is doing. The margin and the corner each have
   * them. Quarto's class for lists of links lets the page's theme style them.
   */
  class PanelLinks {
    constructor(suffix, actions) {
      this.root = element('div', 'quarto-code-links qpyodide-panel')
      this.root.setAttribute('role', 'group')
      this.root.setAttribute('aria-label', 'Python')

      this.heading = element('h2', '', 'Python')
      const mark = element('span', 'qpyodide-mark')
      mark.setAttribute('aria-hidden', 'true')
      this.heading.append(mark)

      this.run = link(`qpyodide-run-all${suffix}`, 'bi-play', 'Run all cells', actions.runAll)
      this.run.title = 'Run every cell in order'
      this.stop = link(`qpyodide-stop-all${suffix}`, 'bi-stop-fill', 'Stop all cells', actions.stopAll)
      this.stop.title = 'Stop the running cell and empty the queue'
      this.stop.hidden = true
      const history = link(`qpyodide-view-history${suffix}`, 'bi-clock-history', 'View history', actions.viewHistory)
      history.title = 'View Python history'
      const restart = link(`qpyodide-restart${suffix}`, 'bi-arrow-clockwise', 'Restart', actions.restart)
      restart.title = 'Restart Python (clears variables)'

      // Under Run and Stop, so that neither moves when there is news.
      this.status = element('div', 'qpyodide-page-status')
      this.status.id = `qpyodide-page-status${suffix}`
      this.headline = element('a', 'qpyodide-page-headline')
      this.comma = document.createTextNode('')
      this.time = element('span', 'qpyodide-page-time')
      this.detail = element('div', 'qpyodide-page-detail')
      this.status.append(this.headline, this.comma, this.time, ' ', this.detail)

      const list = element('ul')
      for (const nodes of [[this.run, this.stop, this.status], [history], [restart]]) {
        const item = element('li')
        item.append(...nodes)
        list.append(item)
      }
      this.root.append(this.heading, list)
    }

    render({ phase, headline, title = '', cell, time = '', detail = '', busy }) {
      this.heading.dataset.phase = phase
      this.heading.title = title
      this.status.dataset.phase = phase
      this.headline.textContent = headline
      if (cell) this.headline.href = `#${cell.element.id}`
      else this.headline.removeAttribute('href')
      this.comma.data = time ? ', ' : ''
      this.time.textContent = time
      this.detail.replaceChildren(detail)
      // The dot says "Ready" to everyone but a screen reader.
      this.headline.classList.toggle('qpyodide-visually-hidden', phase === 'ready')
      this.status.classList.toggle('qpyodide-visually-hidden', phase === 'ready' && !detail)
      // One replaces the other, so the reader's focus moves along with it.
      const [shown, gone] = busy ? [this.stop, this.run] : [this.run, this.stop]
      const hadFocus = document.activeElement === gone
      shown.hidden = false
      gone.hidden = true
      if (hadFocus) shown.focus({ preventScroll: true })
    }
  }

  class PagePanel {
    constructor({ engine, placement = 'margin', delay = BUSY_DELAY_MS }) {
      this.engine = engine
      this.placement = placement
      this.delay = delay
      this.busyTimer = null
      this.showBusy = false
      this.cells = []
      this.views = []
      this.summary = null
      this.marks = new Map()
      this.message = 'Downloading Python…'
      this.failed = false
      this.version = ''
      this.failedPackages = []
      // The cell whose error ended the last Run all.
      this.stoppedAt = null
    }

    /** Whether the page shows the panel anywhere. */
    get visible() {
      return this.views.length > 0
    }

    links(suffix = '') {
      const links = new PanelLinks(suffix, {
        // A second click of a double click lands here before Stop takes over.
        runAll: () => { if (!this.cells.some((cell) => cell.pending)) this.runAll() },
        stopAll: () => this.stopAll(),
        viewHistory: () => qpyodide.history.openDialog(),
        restart: () => this.engine.restart(),
      })
      this.views.push(links)
      return links.root
    }

    mount() {
      if (this.placement === 'none') return
      if (document.querySelector('.reveal .slides')) {
        const Reveal = globalThis.Reveal
        const add = () => addToRevealMenu([
          link('qpyodide-run-all', 'bi-play', 'Run all cells', () => this.runAll()),
          link('qpyodide-view-history', 'bi-clock-history', 'View Python history', () => qpyodide.history.openDialog()),
          link('qpyodide-restart', 'bi-arrow-clockwise', 'Restart Python', () => this.engine.restart()),
        ])
        if (Reveal && typeof Reveal.isReady === 'function' && !Reveal.isReady()) Reveal.on('ready', add)
        else add()
        return
      }

      // Dashboards have no margin.
      if (document.body.classList.contains('quarto-dashboard')) this.placement = 'corner'
      if (this.placement !== 'corner') marginSidebar().appendChild(this.links())
      this.mountFloat()
      // Quarto folds and unfolds entries as the reader scrolls.
      const contents = document.getElementById('TOC')
      if (contents) {
        new MutationObserver(() => this.markContents()).observe(contents, { attributes: true, attributeFilter: ['class'], subtree: true })
      }
      this.update()
    }

    mountFloat() {
      const float = element('details', 'qpyodide-float')
      float.id = 'qpyodide-float'
      if (this.placement === 'corner') float.classList.add('qpyodide-float-always')
      this.summary = element('summary')
      const mark = element('span', 'qpyodide-mark')
      mark.setAttribute('aria-hidden', 'true')
      this.summaryText = element('span', 'qpyodide-float-text')
      this.summaryRest = element('span', 'qpyodide-visually-hidden')
      this.summary.append(mark, this.summaryText, this.summaryRest)
      const links = this.links('-float')
      float.append(this.summary, links)

      const close = () => {
        float.open = false
        this.summary.focus({ preventScroll: true })
      }
      // Close after a choice, so the page behind it is visible again.
      links.addEventListener('click', (event) => {
        if (event.target.closest('a[href]')) close()
      })
      float.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && float.open) close()
      })
      document.addEventListener('click', (event) => {
        if (!float.contains(event.target)) float.open = false
      })
      document.body.appendChild(float)
    }

    /** Follow these cells. Setup and output cells run by themselves, so only interactive ones count. */
    watch(cells) {
      this.cells = cells.filter((cell) => cell.options.context === 'interactive')
      for (const cell of this.cells) cell.onPhase = () => this.update()
      this.update()
    }

    progress(message) {
      this.message = message
      this.update()
    }

    ready(version, failedPackages = []) {
      this.message = ''
      this.version = version
      this.failedPackages = failedPackages
      this.update()
    }

    fatal(reason) {
      this.failed = true
      this.message = reason
      this.update()
    }

    /** Python lost its variables, so no section counts as done any more. */
    restarting() {
      for (const cell of this.cells) {
        if (!cell.pending && cell.phase === 'done') cell.setPhase('idle')
      }
      this.update()
    }

    /** Run the interactive cells in order, ending at the first that fails or is stopped. */
    runAll() {
      this.stoppedAt = null
      const queued = []
      let ended = false
      for (const cell of this.cells) {
        // Heard before the next cell can start.
        const onDone = ({ error, stopped }) => {
          // Taking one cell out of the queue doesn't end the rest.
          if (ended || cell.phase === 'skipped' || (!stopped && !error)) return
          ended = true
          if (error && !stopped) this.stoppedAt = cell
          for (const other of queued) if (other !== cell && other.pending) other.stop()
          this.update()
        }
        if (cell.run(undefined, { onDone })) queued.push(cell)
      }
    }

    /** Withdraw what is waiting first, so that nothing starts in its place. */
    stopAll() {
      const pending = this.cells.filter((cell) => cell.pending)
      for (const cell of pending.filter((each) => each.phase === 'queued')) cell.stop()
      for (const cell of pending.filter((each) => each.phase !== 'queued')) cell.stop()
    }

    state() {
      if (this.failed) return { phase: 'failed', headline: "Python couldn't start", detail: this.message }
      const pending = this.showBusy ? this.cells.filter((cell) => cell.pending) : []
      const busy = pending.length > 0
      const cell = pending.find((each) => BUSY.includes(each.phase))
      if (!cell) {
        const waiting = busy ? `${plural(pending.length, 'cell')} waiting` : ''
        if (this.message) return { phase: 'starting', headline: this.message, detail: waiting, busy }
        return { phase: 'ready', headline: 'Ready', title: `Ready, version ${this.version}`, detail: waiting || this.idleNote(), busy }
      }
      const others = pending.length - 1
      const waiting = others ? `${plural(others, 'cell')} waiting` : ''
      const name = nameOf(cell)
      switch (cell.phase) {
        case 'waiting':
          return { phase: 'waiting', headline: `${name} needs an answer`, cell, detail: waiting, busy }
        case 'installing':
          return { phase: 'running', headline: cell.activityText, cell, detail: [`for ${name}`, waiting].filter(Boolean).join(', '), busy }
        default:
          return { phase: 'running', headline: `Running ${name}`, cell, time: cell.seconds >= 1 ? `${cell.seconds} s` : '', detail: waiting, busy }
      }
    }

    idleNote() {
      if (this.stoppedAt?.phase !== 'error') {
        return this.failedPackages.length ? `Couldn't install: ${this.failedPackages.join(', ')}` : ''
      }
      const note = element('span', '', 'Stopped at an error in ')
      const anchor = element('a', '', nameOf(this.stoppedAt))
      anchor.href = `#${this.stoppedAt.element.id}`
      note.append(anchor)
      return note
    }

    update() {
      if (!this.visible) return
      this.noticeBusy()
      // Each view needs its own copy of a detail that is an element.
      for (const view of this.views) view.render(this.state())
      const { phase, headline } = this.state()
      this.summary.dataset.phase = phase
      this.summaryText.textContent = phase === 'ready' ? 'Python' : headline
      this.summaryRest.textContent = phase === 'ready' ? ' is ready' : ''
      this.markContents()
    }

    /** Show that cells are busy only once they have been for a moment. */
    noticeBusy() {
      if (!this.cells.some((cell) => cell.pending)) {
        clearTimeout(this.busyTimer)
        this.busyTimer = null
        this.showBusy = false
      } else if (!this.delay) {
        this.showBusy = true
      } else if (!this.showBusy && this.busyTimer === null) {
        this.busyTimer = setTimeout(() => {
          this.busyTimer = null
          this.showBusy = true
          this.update()
        }, this.delay)
      }
    }

    /** The entry for the closest section around `cell` that the table of contents lists and shows. */
    entryFor(cell) {
      let section = cell.element.closest('section[id]')
      while (section) {
        const id = CSS.escape(section.id)
        const entry = document.querySelector(`#TOC a[href="#${id}"], #TOC a[data-scroll-target="#${id}"]`)
        if (entry && !entry.closest('ul.collapse')) return entry
        section = section.parentElement?.closest('section[id]')
      }
      return null
    }

    markContents() {
      const phases = new Map()
      for (const cell of this.cells) {
        const entry = this.entryFor(cell)
        if (entry) phases.set(entry, [...(phases.get(entry) || []), cell.phase === 'installing' ? 'running' : cell.phase])
      }
      for (const [entry, mark] of this.marks) {
        if (phases.has(entry)) continue
        mark.remove()
        this.marks.delete(entry)
      }
      for (const [entry, list] of phases) {
        const phase = Object.keys(MARKS).find((name) => (name === 'done' ? list.every((each) => each === 'done') : list.includes(name)))
        let mark = this.marks.get(entry)
        if (!phase) {
          mark?.remove()
          this.marks.delete(entry)
          continue
        }
        if (!mark) {
          mark = element('span', 'qpyodide-toc-mark')
          mark.setAttribute('role', 'img')
          entry.append(mark)
          this.marks.set(entry, mark)
        }
        mark.dataset.phase = phase
        mark.title = MARKS[phase]
        mark.setAttribute('aria-label', MARKS[phase])
      }
    }
  }

  qpyodide.PagePanel = PagePanel
})()
