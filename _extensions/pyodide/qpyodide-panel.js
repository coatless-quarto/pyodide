// quarto-pyodide panel: what Python is doing across the whole page, with the
// controls that act on every cell. It sits in the right margin, or behind a
// button in the corner if the author prefers or the screen has no margin, and
// marks each section's cells in the table of contents. Slides have all of this
// in their menu, or a button for the controls if they have no menu.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const BUSY = ['installing', 'running', 'waiting']

  // Don't show the page as busy for cells that finish at once.
  const BUSY_DELAY_MS = 400

  // What one cell is enough for to mark its section in the table of contents,
  // most urgent first.
  const MARKS = {
    waiting: 'Waiting for your answer',
    running: 'Running',
    queued: 'Queued',
    error: 'Error',
    wrong: 'Not correct yet',
  }

  /** What a cell adds to the mark of its section. */
  function markOf(cell) {
    if (cell.phase === 'installing') return 'running'
    if (cell.phase !== 'done' || !cell.checkButton) return cell.phase
    // That the code of an exercise ran says nothing about the answer.
    if (!cell.verdict) return 'unchecked'
    return cell.verdict.correct === false ? 'wrong' : 'done'
  }

  /** Why a section's mark is still a ring. */
  function whyUnfinished(marks) {
    if (marks.every((mark) => mark === 'idle')) return 'Not run yet'
    return marks.every((mark) => mark === 'unchecked' || mark === 'done') ? 'Not checked yet' : 'Not finished'
  }

  const nameOf = (cell) => qpyodide.cellName(cell.label)

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  /** An action that looks like the links Quarto puts in the margin. */
  function link(id, iconName, label, onClick) {
    const anchor = element('a')
    anchor.href = '#'
    anchor.id = id
    anchor.setAttribute('role', 'button')
    const icon = qpyodide.icon(iconName)
    // Quarto's class for the icons of its links, which keeps them apart from the text.
    icon.classList.add('bi')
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

  /**
   * The same for slides, which have no margin: controls and status in the menu's
   * tools, and a mark on the button that opens the menu.
   */
  /** Grey a control that has nothing to do yet. */
  function disable(control, disabled) {
    if (disabled) control.setAttribute('aria-disabled', 'true')
    else control.removeAttribute('aria-disabled')
  }

  class SlideMenu {
    constructor(list, actions) {
      this.actions = actions
      this.busy = false
      this.panel = list.parentElement
      this.button = document.querySelector('.slide-menu-button')
      this.button.append(element('span', 'qpyodide-mark'))

      this.status = element('li', 'qpyodide-menu-status')
      this.heading = element('span', '', 'Python')
      this.heading.append(element('span', 'qpyodide-mark'))
      this.message = element('span', 'qpyodide-page-detail')
      this.status.append(this.heading, ' ', this.message)

      const last = list.querySelector('li.slide-tool-item:last-child')
      let next = last ? parseInt(last.dataset.item, 10) + 1 : 0
      const tool = (id, iconName, label, onClick) => {
        const item = element('li', 'slide-tool-item')
        item.dataset.item = String(next++)
        const anchor = link(id, iconName, ` ${label}`, () => {
          onClick()
          globalThis.Reveal?.getPlugin?.('menu')?.closeMenu?.()
        })
        // The box that shows the shortcut of the other tools.
        const box = element('kbd')
        anchor.prepend(box)
        box.append(anchor.querySelector('i'))
        item.append(anchor)
        return item
      }
      const run = tool('qpyodide-run-all', 'play', 'Run all cells', () => (this.busy ? actions.stopAll() : actions.runAll()))
      this.run = run.firstChild
      const variables = tool('qpyodide-view-variables', 'table', 'View variables', actions.viewVariables)
      const history = tool('qpyodide-view-history', 'clock-rotate-left', 'View history', actions.viewHistory)
      const restart = tool('qpyodide-restart', 'rotate-right', 'Restart', actions.restart)
      this.restart = restart.firstChild
      list.append(this.status, run, variables, history, restart)
    }

    /** Open the menu at Python's tools, which come after those of the deck. */
    open() {
      globalThis.Reveal?.getPlugin?.('menu')?.openPanel?.(null, this.panel.dataset.panel)
      this.panel.scrollTop += this.status.getBoundingClientRect().top - this.panel.getBoundingClientRect().top
    }

    render({ phase, headline, cell, detail = '', busy }) {
      this.heading.dataset.phase = phase
      this.button.dataset.phase = phase
      this.message.replaceChildren(headline, cell || !detail ? '' : ' ', detail)
      this.busy = busy
      disable(this.restart, phase === 'idle')
      this.run.querySelector('i').dataset.icon = busy ? 'stop' : 'play'
      this.run.lastChild.data = busy ? ' Stop all cells' : ' Run all cells'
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

      this.run = link(`qpyodide-run-all${suffix}`, 'page-run', 'Run all cells', actions.runAll)
      this.run.title = 'Run every cell in order'
      this.stop = link(`qpyodide-stop-all${suffix}`, 'page-stop', 'Stop all cells', actions.stopAll)
      this.stop.title = 'Stop the running cell and empty the queue'
      this.stop.hidden = true
      const variables = link(`qpyodide-view-variables${suffix}`, 'page-variables', 'View variables', actions.viewVariables)
      variables.title = 'View Python variables'
      const history = link(`qpyodide-view-history${suffix}`, 'page-history', 'View history', actions.viewHistory)
      history.title = 'View Python history'
      this.restart = link(`qpyodide-restart${suffix}`, 'page-restart', 'Restart', actions.restart)
      this.restart.title = 'Restart Python (clears variables)'

      // One line that is always there, so the links below it stay put.
      this.status = element('div', 'qpyodide-page-status')
      this.status.id = `qpyodide-page-status${suffix}`
      this.headline = element('a', 'qpyodide-page-headline')
      this.gap = document.createTextNode('')
      this.detail = element('span', 'qpyodide-page-detail')
      this.status.append(this.headline, this.gap, this.detail)

      const list = element('ul')
      for (const nodes of [[this.run, this.stop], [variables], [history], [this.restart]]) {
        const item = element('li')
        item.append(...nodes)
        list.append(item)
      }
      this.root.append(this.heading, this.status, list)
    }

    render({ phase, headline, title = '', cell, detail = '', busy }) {
      this.heading.dataset.phase = phase
      this.heading.title = title
      this.status.dataset.phase = phase
      this.headline.textContent = headline
      if (cell) this.headline.href = `#${cell.element.id}`
      else this.headline.removeAttribute('href')
      // While busy, the detail finishes the sentence. Otherwise it stands alone.
      this.gap.data = cell ? '' : ' '
      this.detail.replaceChildren(detail)
      // News takes the place of "Ready", which the dot says too.
      this.headline.classList.toggle('qpyodide-visually-hidden', phase === 'ready' && Boolean(detail))
      disable(this.restart, phase === 'idle')
      // One replaces the other, so the reader's focus moves along with it.
      const [shown, gone] = busy ? [this.stop, this.run] : [this.run, this.stop]
      const hadFocus = document.activeElement === gone
      shown.hidden = false
      gone.hidden = true
      if (hadFocus) shown.focus({ preventScroll: true })
    }
  }

  class PagePanel {
    constructor({ engine, placement = 'margin', delay = BUSY_DELAY_MS, onTools = () => {} }) {
      this.engine = engine
      this.placement = placement
      this.delay = delay
      // Hears how to open the tools on slides, and where they are.
      this.onTools = onTools
      this.busyTimer = null
      this.showBusy = false
      this.cells = []
      this.views = []
      this.summary = null
      // The menu's list of slides, on slides.
      this.slides = null
      this.marks = new Map()
      this.message = 'Loading Python…'
      this.failed = false
      this.unused = false
      this.version = ''
      this.failedPackages = []
      this.variables = new qpyodide.VariablesWindow(engine)
      // The cell whose error ended the last Run all.
      this.stoppedAt = null
    }

    get onSlides() {
      return document.querySelector('.reveal .slides') !== null
    }

    /** Whether the page itself shows the panel. On slides, the reader has to open it. */
    get visible() {
      return this.summary !== null && !this.onSlides
    }

    get actions() {
      return {
        // A second click of a double click lands here before Stop takes over.
        runAll: () => { if (!this.cells.some((cell) => cell.pending)) this.runAll() },
        stopAll: () => this.stopAll(),
        viewVariables: () => this.variables.open(),
        viewHistory: () => qpyodide.history.openDialog(),
        restart: () => this.engine.restart(),
      }
    }

    links(suffix = '') {
      const links = new PanelLinks(suffix, this.actions)
      this.views.push(links)
      return links.root
    }

    mountSlideMenu() {
      const tools = document.querySelector('div[data-panel="Custom0"] > ul.slide-menu-items')
      // With `menu: false`, Quarto has a menu that only opens at a key.
      if (!tools || !document.querySelector('.slide-menu-button')) {
        this.mountSlideButton()
        return
      }
      this.slides = document.querySelector('div[data-panel="Slides"]')
      const menu = new SlideMenu(tools, this.actions)
      this.views.push(menu)
      this.onTools(() => menu.open())
      this.update()
    }

    mount() {
      if (this.placement === 'none') return
      if (this.onSlides) {
        const Reveal = globalThis.Reveal
        if (Reveal && typeof Reveal.isReady === 'function' && !Reveal.isReady()) Reveal.on('ready', () => this.mountSlideMenu())
        else this.mountSlideMenu()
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

    /** Something that opens `links`, and closes after a choice, on Escape and on a click elsewhere. */
    popup(className, links, ...face) {
      const root = element('details', className)
      this.summary = element('summary')
      this.summary.append(...face)
      root.append(this.summary, links)

      // On slides, the keys are for the slides again after a click.
      const close = (clicked) => {
        root.open = false
        if (clicked && this.onSlides) document.activeElement?.blur()
        else this.summary.focus({ preventScroll: true })
      }
      // Close after a choice, so what is behind it is visible again.
      links.addEventListener('click', (event) => {
        if (event.target.closest('a[href]')) close(event.detail > 0)
      })
      root.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !root.open) return
        event.stopPropagation()
        close(false)
      })
      document.addEventListener('click', (event) => {
        if (!root.contains(event.target)) root.open = false
      })
      return root
    }

    /** What the button is called, which says what Python is doing. */
    summaryName() {
      this.summaryText = element('span', 'qpyodide-float-text')
      this.summaryRest = element('span', 'qpyodide-visually-hidden')
      return [this.summaryText, this.summaryRest]
    }

    mark() {
      const mark = element('span', 'qpyodide-mark')
      mark.setAttribute('aria-hidden', 'true')
      return mark
    }

    mountFloat() {
      const float = this.popup('qpyodide-float', this.links('-float'), this.mark(), ...this.summaryName())
      float.id = 'qpyodide-float'
      if (this.placement === 'corner') float.classList.add('qpyodide-float-always')
      document.body.appendChild(float)
    }

    /** Slides without a menu have a button where the button of the menu would be. */
    mountSlideButton() {
      const deck = document.querySelector('.reveal')
      // The corner is shared with quarto-webr, which adds its own button.
      let corner = deck.querySelector(':scope > .quarto-slide-buttons')
      if (!corner) {
        corner = element('div', 'quarto-slide-buttons')
        deck.append(corner)
      }
      const name = element('span', 'qpyodide-visually-hidden')
      name.append(...this.summaryName())
      const button = this.popup('qpyodide-slide-button', this.links(), qpyodide.icon('python'), name, this.mark())
      this.summary.addEventListener('click', (event) => {
        if (button.open && event.detail) this.summary.blur()
      })
      // Slides move on at the space bar.
      button.addEventListener('keydown', (event) => {
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
      })
      corner.append(button)
      this.onTools(() => { button.open = true }, 'at the ', 'bottom left')
      this.update()
    }

    /** Follow these cells. Setup and output cells run by themselves, so only interactive ones count. */
    watch(cells) {
      this.cells = cells.filter((cell) => cell.options.context === 'interactive')
      for (const cell of this.cells) cell.onPhase = () => this.update()
      this.variables.environments = [...new Set(cells.map((cell) => cell.options.envir).filter(Boolean))]
      this.update()
    }

    /** Python loads once the reader uses it. */
    waitForUse() {
      this.unused = true
      this.update()
    }

    progress(message) {
      this.unused = false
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
    runAll(cells = this.cells) {
      this.stoppedAt = null
      const queued = []
      let ended = false
      for (const cell of cells) {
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
      if (this.unused) return { phase: 'idle', headline: 'Loads when you run code' }
      if (this.failed) return { phase: 'failed', headline: "Python couldn't start", detail: this.message }
      const pending = this.showBusy ? this.cells.filter((cell) => cell.pending) : []
      const busy = pending.length > 0
      const cell = pending.find((each) => BUSY.includes(each.phase))
      if (!cell) {
        const waiting = busy ? `${pending.length} waiting` : ''
        if (this.message) return { phase: 'starting', headline: this.message, detail: waiting, busy }
        return { phase: 'ready', headline: 'Ready', title: `Ready, version ${this.version}`, detail: waiting || this.idleNote(), busy }
      }
      const others = pending.length - 1
      const waiting = others ? `, ${others} waiting` : ''
      const name = nameOf(cell)
      switch (cell.phase) {
        case 'waiting':
          return { phase: 'waiting', headline: `${name.replace(/^cell /, 'Cell ')} needs an answer`, cell, detail: waiting, busy }
        case 'installing':
          return { phase: 'running', headline: cell.activityText, cell, detail: ` for ${name}${waiting}`, busy }
        default:
          return { phase: 'running', headline: `Running ${name}`, cell, detail: waiting || (cell.seconds >= 1 ? `, ${cell.seconds} s` : ''), busy }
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
      this.noticeBusy()
      qpyodide.expandedView?.update()
      if (!this.views.length) return
      // Each view needs its own copy of a detail that is an element.
      for (const view of this.views) view.render(this.state())
      if (this.summary) {
        const { phase, headline } = this.state()
        this.summary.dataset.phase = phase
        const rest = { ready: ' is ready', idle: ' loads when you run code' }[phase]
        this.summaryText.textContent = rest ? 'Python' : headline
        this.summaryRest.textContent = rest ?? ''
      }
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
      if (this.slides) {
        const slide = cell.element.closest('.slides section')
        if (!slide) return null
        const { h, v = 0 } = globalThis.Reveal.getIndices(slide)
        return this.slides.querySelector(`li[data-slide-h="${h}"][data-slide-v="${v}"] .slide-menu-item-title`)
      }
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
      const sections = new Map()
      for (const cell of this.cells) {
        const entry = this.entryFor(cell)
        if (entry) sections.set(entry, [...(sections.get(entry) || []), cell])
      }
      for (const [entry, mark] of this.marks) {
        if (sections.has(entry)) continue
        mark.remove()
        this.marks.delete(entry)
      }
      for (const [entry, cells] of sections) {
        let mark = this.marks.get(entry)
        if (!mark) {
          mark = element('span', 'qpyodide-toc-mark')
          mark.setAttribute('role', 'img')
          entry.append(mark)
          this.marks.set(entry, mark)
        }
        this.showMark(mark, cells)
      }
    }

    /** Let a mark say how far these cells are. */
    showMark(mark, cells) {
      const list = cells.map(markOf)
      const active = Object.keys(MARKS).find((name) => list.includes(name))
      const finished = list.every((each) => each === 'done')
      mark.dataset.phase = active ?? (finished ? 'done' : 'idle')
      mark.title = MARKS[active] ?? (finished ? 'Done' : whyUnfinished(list))
      mark.setAttribute('aria-label', mark.title)
    }
  }

  qpyodide.PagePanel = PagePanel
})()
