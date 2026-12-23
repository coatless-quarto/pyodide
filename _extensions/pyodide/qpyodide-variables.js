// quarto-pyodide variables: a small window that lists what the reader's code
// has defined, or the rows of one table. It stays open in a corner while cells
// run and follows along.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const COLUMNS = ['Name', 'Type', 'Value']

  const EMPTY = 'No variables yet. Run a cell that creates some.'
  const STARTING = 'Python is starting.'
  const FAILED = "Python couldn't start."
  const WAITING = 'Waiting for the running cell.'
  const TITLE = 'Python variables'

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function iconButton(icon, label, onClick) {
    const button = element('button', 'qpyodide-button')
    button.type = 'button'
    button.title = label
    button.setAttribute('aria-label', label)
    const picture = element('i', `fa-solid ${icon}`)
    picture.setAttribute('aria-hidden', 'true')
    button.append(picture)
    button.addEventListener('click', onClick)
    return button
  }

  const count = (number) => number.toLocaleString('en')
  const inEnvir = ({ envir }) => (envir ? ` in ${envir}` : '')
  const viewLabel = (variable) => `View ${variable.name}${inEnvir(variable)}`

  /** The table in the HTML from pandas or polars, without the styles they add. */
  function readTable({ html, types }) {
    const template = document.createElement('template')
    template.innerHTML = html
    const table = template.content.querySelector('table')
    const titles = [...(table.tHead?.rows[0]?.cells ?? [])]
    // Columns come after the row labels.
    if (types?.length) titles.slice(-types.length).forEach((title, i) => title.append(element('small', '', types[i])))
    // With several labels to a row, they can't all stay in view.
    if (table.tBodies[0]?.rows[0]?.querySelectorAll('th').length === 1) table.classList.add('qpyodide-table-labeled')
    return table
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
      // The environments of the page's cells, in order.
      this.environments = []
      // The one a cell asked for, listed even if it is empty, and whether to
      // bring it into view when the list arrives.
      this.asked = null
      this.seek = false
      // The variables as Python last listed them.
      this.latest = []
      // The table that is open instead of the list: {envir, name, start}.
      this.table = null
    }

    /** Open the window where it lists this environment. */
    openAt(envir) {
      this.asked = envir
      this.seek = true
      if (!this.root) {
        this.open()
        return
      }
      if (this.table) this.backToList()
      this.refresh()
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
      this.heading = element('h2')
      this.heading.id = 'qpyodide-variables-title'
      this.root.setAttribute('aria-labelledby', this.heading.id)
      this.back = iconButton('fa-chevron-left', 'Back to all variables', () => this.backToList())
      this.closer = iconButton('fa-xmark', 'Close Python variables', () => this.close())
      this.header = element('header')

      this.list = element('div', 'qpyodide-variables-list')
      // Lets keyboard users scroll it.
      this.list.tabIndex = 0
      this.footer = element('footer')
      this.root.append(this.header, this.list, this.footer)
      this.root.addEventListener('keydown', (event) => {
        // The arrow keys scroll in here, and must not turn a slide as well.
        event.stopPropagation()
        if (event.key !== 'Escape') return
        if (this.table) this.backToList()
        else this.close()
      })
      this.showTitle()
      dock().append(this.root)
      this.closer.focus({ preventScroll: true })
      this.refresh()
    }

    close() {
      const hadFocus = this.root.contains(document.activeElement)
      this.root.remove()
      this.root = null
      this.shown = null
      this.asked = null
      this.table = null
      if (hadFocus) this.opener?.focus({ preventScroll: true })
    }

    /** Title the window after a table, or say that it lists the variables. */
    showTitle(name, detail) {
      this.root.classList.toggle('qpyodide-variables-table-open', Boolean(name))
      this.heading.replaceChildren(name ?? TITLE, ...(detail ? [' ', element('small', '', detail)] : []))
      this.header.replaceChildren(...(name ? [this.back] : []), this.heading, this.closer)
      this.footer.replaceChildren()
    }

    /** Do `work`, which may replace the button that has the focus. */
    keepFocus(work, otherwise = this.closer) {
      const label = this.root.contains(document.activeElement) && document.activeElement.getAttribute('aria-label')
      work()
      if (label === false || this.root.contains(document.activeElement)) return
      const same = [...this.root.querySelectorAll('button:enabled')].find((button) => button.getAttribute('aria-label') === label)
      const next = same ?? (typeof otherwise === 'function' ? otherwise() : otherwise)
      next.focus({ preventScroll: true })
    }

    follow() {
      if (this.following) return
      this.following = true
      const whenOpen = (work) => (...args) => { if (this.root) work(...args) }
      const refresh = whenOpen(() => this.refresh())
      for (const event of ['ran', 'ready']) this.engine.on(event, refresh)
      const lost = (reason) => whenOpen(() => {
        this.latest = []
        if (this.table) this.backToList()
        this.explain(reason)
      })
      this.engine.on('restarting', lost(STARTING))
      this.engine.on('fatal', lost(FAILED))
      this.engine.on('variables', whenOpen((variables) => {
        this.latest = variables
        if (!this.table) this.keepFocus(() => this.show(variables))
      }))
      this.engine.on('table', whenOpen(({ envir, name, table }) => {
        if (name !== this.table?.name || envir !== this.table.envir) return
        if (table) this.showTable(table)
        else this.backToList()
      }))
    }

    refresh() {
      // Once Python is ready, the list takes the place of this at once.
      if (this.shown === null && !this.table) {
        this.explain({ ready: this.engine.active ? WAITING : '', failed: FAILED }[this.engine.state] ?? STARTING)
      }
      this.engine.requestVariables()
      if (this.table) this.engine.requestTable(this.table)
    }

    openTable({ envir, name }) {
      this.table = { envir, name, start: 0 }
      this.scrolled = this.list.scrollTop
      // The list stays until the table is there, which takes a moment only
      // unless a cell is running.
      if (this.engine.active) {
        this.keepFocus(() => {
          this.showTitle(name)
          this.explain(WAITING)
        }, this.back)
      }
      this.engine.requestTable(this.table)
    }

    backToList() {
      const label = viewLabel(this.table)
      this.table = null
      this.keepFocus(() => {
        this.showTitle()
        const seeking = this.seek
        this.show(this.latest)
        if (!seeking) this.list.scrollTop = this.scrolled
      }, () => [...this.list.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === label) ?? this.closer)
    }

    showTable(table) {
      const { envir, name } = this.table
      this.keepFocus(() => {
        if (table.error) {
          this.showTitle(name)
          this.explain(`Python couldn't show this one. ${table.error}`)
          return
        }
        const { type, size, rows, start, count: many, columns, width } = table
        const turned = start !== this.table.start
        this.table.start = start
        this.showTitle(name, `${type}${inEnvir(this.table)}, ${size}`)
        const { scrollTop, scrollLeft } = this.list
        const again = this.list.querySelector('.qpyodide-table')
        const holder = element('div', 'qpyodide-table')
        holder.append(readTable(table))
        this.list.replaceChildren(holder)
        this.list.scrollTop = again && !turned ? scrollTop : 0
        this.list.scrollLeft = again ? scrollLeft : 0

        const parts = []
        if (many < rows) parts.push(`rows ${count(start + 1)} to ${count(start + many)} of ${count(rows)}`)
        if (width < columns) parts.push(`first ${count(width)} of ${count(columns)} columns`)
        if (!parts.length) return
        const text = parts.join(', ')
        this.footer.append(element('span', 'qpyodide-table-position', text[0].toUpperCase() + text.slice(1)))
        if (many === rows) return
        const turn = (icon, label, to) => {
          const button = iconButton(icon, label, () => this.engine.requestTable({ envir, name, start: to }))
          button.disabled = to < 0 || to >= rows
          return button
        }
        this.footer.append(
          turn('fa-chevron-left', 'Previous rows', start - 1),
          turn('fa-chevron-right', 'Next rows', start + many),
        )
      }, this.back)
    }

    /** Say why nothing is listed. */
    explain(text) {
      this.shown = null
      this.list.replaceChildren(element('p', '', text))
    }

    /** The variables by environment, the shared ones first and the others in the order of the page. */
    grouped(variables) {
      const groups = new Map([['global', []], ...this.environments.map((envir) => [envir, []])])
      for (const variable of variables) {
        const { envir = 'global' } = variable
        if (!groups.has(envir)) groups.set(envir, [])
        groups.get(envir).push(variable)
      }
      return [...groups].filter(([envir, members]) => members.length || envir === this.asked)
    }

    show(variables) {
      const before = this.shown
      const key = ({ envir = '', name }) => JSON.stringify([envir, name])
      this.shown = new Map(variables.map((variable) => [key(variable), `${variable.type} ${variable.value}`]))
      const groups = this.grouped(variables)
      if (!groups.length) {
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
      const fullRow = (cell) => {
        cell.colSpan = COLUMNS.length
        const row = element('tr')
        row.append(cell)
        body.append(row)
        return row
      }
      let found = null
      for (const [envir, members] of groups) {
        // Name the environments only on pages that have some.
        if (groups.length > 1 || envir !== 'global') {
          const heading = element('th', '', envir)
          heading.scope = 'rowgroup'
          const row = fullRow(heading)
          if (envir === this.asked) found = row
        }
        if (!members.length) fullRow(element('td', 'qpyodide-variables-none', EMPTY))
        for (const variable of members) {
          const { name, type, value } = variable
          const row = element('tr', before && before.get(key(variable)) !== this.shown.get(key(variable)) ? 'qpyodide-changed' : '')
          const title = element('th', '', name)
          title.scope = 'row'
          const text = element('td', '', value)
          // Long values are cut off.
          for (const [cell, full] of [[title, name], [text, value]]) cell.title = full
          if (variable.table) {
            const link = element('button', '', name)
            link.type = 'button'
            link.setAttribute('aria-label', viewLabel(variable))
            title.replaceChildren(link)
            row.classList.add('qpyodide-variables-link')
            row.addEventListener('click', () => this.openTable(variable))
          }
          row.append(title, element('td', '', type), text)
          body.append(row)
        }
      }
      const table = element('table', 'qpyodide-variables-table')
      table.append(head, body)
      this.list.replaceChildren(table)
      if (found && this.seek) this.list.scrollTop += found.getBoundingClientRect().top - this.list.getBoundingClientRect().top
      this.seek = false
    }
  }

  qpyodide.VariablesView = VariablesView
})()
