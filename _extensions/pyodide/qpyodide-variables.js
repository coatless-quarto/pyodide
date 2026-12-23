// quarto-pyodide variables: a small window that lists what the reader's code
// has defined. It stays open in a corner while cells run and follows along.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const COLUMNS = ['Name', 'Type', 'Value']

  const EMPTY = 'No variables yet. Run a cell that creates some.'
  const STARTING = 'Python is starting.'
  const FAILED = "Python couldn't start."

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  /** The corner for such windows, which quarto-webr's shares. */
  function dock() {
    let corner = document.querySelector('.quarto-variables')
    if (!corner) {
      corner = element('div', 'quarto-variables')
      document.body.append(corner)
    }
    return corner
  }

  class VariablesView {
    constructor(engine) {
      this.engine = engine
      this.root = null
      this.opener = null
      this.following = false
      // What the window shows, by name. Null until Python has answered.
      this.shown = null
      // The environment to bring into view when the list arrives.
      this.sought = null
    }

    /** Open the window where it lists this environment. */
    openAt(envir) {
      this.sought = envir
      if (this.root) this.refresh()
      else this.open()
    }

    toggle() {
      if (this.root) this.close()
      else this.open()
    }

    open() {
      this.follow()
      this.opener = document.activeElement
      this.root = element('section', 'qpyodide-variables')
      this.root.id = 'qpyodide-variables'
      const heading = element('h2', '', 'Python variables')
      heading.id = 'qpyodide-variables-title'
      this.root.setAttribute('aria-labelledby', heading.id)

      const close = element('button', 'qpyodide-button')
      close.type = 'button'
      close.title = 'Close'
      close.setAttribute('aria-label', 'Close Python variables')
      const icon = element('i', 'fa-solid fa-xmark')
      icon.setAttribute('aria-hidden', 'true')
      close.append(icon)
      close.addEventListener('click', () => this.close())
      const header = element('header')
      header.append(heading, close)

      this.list = element('div', 'qpyodide-variables-list')
      // Lets keyboard users scroll it.
      this.list.tabIndex = 0
      this.root.append(header, this.list)
      this.root.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        this.close()
      })
      dock().append(this.root)
      close.focus({ preventScroll: true })
      this.refresh()
    }

    close() {
      const hadFocus = this.root.contains(document.activeElement)
      this.root.remove()
      this.root = null
      this.shown = null
      this.sought = null
      if (hadFocus) this.opener?.focus({ preventScroll: true })
    }

    follow() {
      if (this.following) return
      this.following = true
      const whenOpen = (work) => (...args) => { if (this.root) work(...args) }
      const refresh = whenOpen(() => this.refresh())
      for (const event of ['ran', 'ready']) this.engine.on(event, refresh)
      this.engine.on('restarting', whenOpen(() => this.explain(STARTING)))
      this.engine.on('fatal', whenOpen(() => this.explain(FAILED)))
      this.engine.on('variables', whenOpen((variables) => this.show(variables)))
    }

    refresh() {
      // Once Python is ready, the list takes the place of this at once.
      if (this.shown === null) this.explain({ ready: '', failed: FAILED }[this.engine.state] ?? STARTING)
      this.engine.requestVariables()
    }

    /** Say why nothing is listed. */
    explain(text) {
      this.shown = null
      this.list.replaceChildren(element('p', '', text))
    }

    show(variables) {
      const before = this.shown
      const key = ({ envir = '', name }) => JSON.stringify([envir, name])
      this.shown = new Map(variables.map((variable) => [key(variable), `${variable.type} ${variable.value}`]))
      if (!variables.length) {
        this.list.replaceChildren(element('p', '', EMPTY))
        return
      }
      const head = element('thead')
      const titles = element('tr')
      for (const column of COLUMNS) {
        const title = element('th', '', column)
        title.scope = 'col'
        titles.append(title)
      }
      head.append(titles)
      const body = element('tbody')
      let found = null
      // Name the environments only on pages that have some.
      let heading = variables.some(({ envir }) => envir) ? null : 'global'
      for (const variable of variables) {
        const { name, type, value, envir = 'global' } = variable
        if (envir !== heading) {
          heading = envir
          const group = element('th', '', envir)
          group.scope = 'rowgroup'
          group.colSpan = COLUMNS.length
          const row = element('tr')
          row.append(group)
          body.append(row)
          if (envir === this.sought) found = row
        }
        const row = element('tr', before && before.get(key(variable)) !== this.shown.get(key(variable)) ? 'qpyodide-changed' : '')
        const title = element('th', '', name)
        title.scope = 'row'
        const text = element('td', '', value)
        // Long values are cut off.
        for (const [cell, full] of [[title, name], [text, value]]) cell.title = full
        row.append(title, element('td', '', type), text)
        body.append(row)
      }
      const table = element('table')
      table.append(head, body)
      this.list.replaceChildren(table)
      this.sought = null
      if (found) this.list.scrollTop += found.getBoundingClientRect().top - this.list.getBoundingClientRect().top
    }
  }

  qpyodide.VariablesView = VariablesView
})()
