// quarto-pyodide variables: lists of what the reader's code has defined, which
// can show the rows of one table instead. One window has the variables of the
// whole page, and each cell with an environment of its own has a list of those.
// Open lists follow along as cells run.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const COLUMNS = ['Name', 'Type', 'Value']

  const EMPTY = 'No variables yet. Run a cell that creates some.'
  const EMPTY_CELL = 'No variables yet. Run code that creates some.'
  const EMPTY_PREPARED = 'No variables yet. Some are ready for you once you run the code.'
  const STARTING = 'Python is starting.'
  const UNUSED = 'Python loads when you run code.'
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
  const keyOf = ({ envir = '', name }) => JSON.stringify([envir, name])

  /** The table in the HTML from pandas or polars, without the styles they add, and the titles and names of its columns. */
  function readTable({ html, types }) {
    const template = document.createElement('template')
    template.innerHTML = html
    const table = template.content.querySelector('table')
    // Columns come after the row labels. Those in groups come without types.
    const titles = types?.length ? [...(table.tHead?.rows[0]?.cells ?? [])].slice(-types.length) : []
    // A series may have no name.
    const names = titles.map((title) => title.textContent.trim() || 'value')
    titles.forEach((title, i) => title.append(element('small', '', types[i])))
    // With several labels to a row, they can't all stay in view.
    if (table.tBodies[0]?.rows[0]?.querySelectorAll('th').length === 1) table.classList.add('qpyodide-table-labeled')
    return { table, titles, names }
  }

  let lastId = 0

  /**
   * What the window and the lists in cells have in common. Each of them says
   * what it lists (`contents`) and where titles go (`title`), and has a `root`
   * and a button to give the focus to if nothing else is left (`home`).
   */
  class VariablesView {
    constructor(engine, backLabel) {
      this.engine = engine
      // Answers with tables come back with this.
      this.id = ++lastId
      this.following = false
      // What the list shows, by name. Null until Python has answered.
      this.shown = null
      // The variables as Python last listed them.
      this.latest = []
      // The table that is open instead of the list: {envir, name, start, sort}.
      // `sort` has the number and name of a column, and whether it goes `down`.
      this.table = null

      this.back = iconButton('fa-chevron-left', backLabel, () => this.backToList())
      this.list = element('div', 'qpyodide-variables-list')
      // Lets keyboard users scroll it.
      this.list.tabIndex = 0
      // Which rows of a table these are, and buttons for the others.
      this.pages = element('div', 'qpyodide-table-pages')
    }

    start() {
      this.follow()
      this.showTitle()
      this.refresh()
    }

    forget() {
      this.shown = null
      this.table = null
    }

    /** What the button that opens a table is called. */
    viewLabel({ name }) {
      return `View ${name}`
    }

    /** Name the open table, or go back to the title of the list. */
    showTitle(name, detail) {
      this.title(name, name ? [name, ...(detail ? [' ', element('small', '', detail)] : [])] : [])
      this.pages.replaceChildren()
    }

    /** Do `work`, which may replace the button that has the focus. */
    keepFocus(work, otherwise = this.home) {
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
      const whenOpen = (work) => (...args) => { if (this.isOpen) work(...args) }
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
        // Another list on the page may have asked. That is no news here.
        const same = this.shown && JSON.stringify(variables) === JSON.stringify(this.latest)
        this.latest = variables
        if (!this.table && !same) this.keepFocus(() => this.show(variables))
      }))
      this.engine.on('table', whenOpen(({ view, envir, name, table }) => {
        if (view !== this.id || name !== this.table?.name || envir !== this.table.envir) return
        if (table) this.showTable(table)
        else this.backToList()
      }))
    }

    refresh() {
      // Once Python is ready, the list takes the place of this at once.
      if (this.shown === null && !this.table) {
        this.explain({ ready: this.engine.active ? WAITING : '', failed: FAILED, idle: UNUSED }[this.engine.state] ?? STARTING)
      }
      this.engine.requestVariables()
      if (this.table) this.requestTable(this.table.start)
    }

    requestTable(start) {
      const { envir, name, sort } = this.table
      this.engine.requestTable({ view: this.id, envir, name, start, sort })
    }

    /** Let the titles of a table sort it by their column: up, down, then as it was. */
    addSorting(titles, names) {
      titles.forEach((title, column) => {
        const name = names[column]
        const button = element('button', 'qpyodide-table-sort')
        button.type = 'button'
        button.title = `Sort by ${name}`
        button.setAttribute('aria-label', button.title)
        button.append(...title.childNodes)
        button.addEventListener('click', () => {
          const { sort } = this.table
          if (sort?.column !== column) this.table.sort = { column, name, down: false }
          else this.table.sort = sort.down ? undefined : { ...sort, down: true }
          this.requestTable(0)
        })
        title.replaceChildren(button)
        const { sort } = this.table
        if (sort?.column === column) title.setAttribute('aria-sort', sort.down ? 'descending' : 'ascending')
      })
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
      this.requestTable(0)
    }

    backToList() {
      const label = this.viewLabel(this.table)
      this.table = null
      this.keepFocus(() => {
        this.showTitle()
        this.show(this.latest)
        this.list.scrollTop = this.scrolled
      }, () => [...this.list.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === label) ?? this.home)
    }

    showTable(table) {
      const { name, sort } = this.table
      const read = table.error ? null : readTable(table)
      if (sort && read && read.names[sort.column] !== sort.name) {
        // The code has made another table, which has something else there.
        this.table.sort = undefined
        this.requestTable(0)
        return
      }
      this.keepFocus(() => {
        if (table.error) {
          this.showTitle(name)
          this.explain(`Python couldn't show this one. ${table.error}`)
          return
        }
        const { size, rows, start, count: many, columns, width } = table
        const turned = start !== this.table.start
        this.table.start = start
        this.showTitle(name, `${this.kindOf(table)}, ${size}`)
        const { scrollTop, scrollLeft } = this.list
        const again = this.list.querySelector('.qpyodide-table')
        const holder = element('div', 'qpyodide-table')
        holder.append(read.table)
        if (rows > 1) this.addSorting(read.titles, read.names)
        this.list.replaceChildren(holder)
        this.list.scrollTop = again && !turned ? scrollTop : 0
        this.list.scrollLeft = again ? scrollLeft : 0

        const parts = []
        if (many < rows) parts.push(`rows ${count(start + 1)} to ${count(start + many)} of ${count(rows)}`)
        if (width < columns) parts.push(`first ${count(width)} of ${count(columns)} columns`)
        if (!parts.length) return
        const text = parts.join(', ')
        this.pages.append(element('span', 'qpyodide-table-position', text[0].toUpperCase() + text.slice(1)))
        if (many === rows) return
        const turn = (icon, label, to) => {
          const button = iconButton(icon, label, () => this.requestTable(to))
          button.disabled = to < 0 || to >= rows
          return button
        }
        this.pages.append(
          turn('fa-chevron-left', 'Previous rows', start - 1),
          turn('fa-chevron-right', 'Next rows', start + many),
        )
      }, this.back)
    }

    /** What the title of an open table says it is. */
    kindOf({ type }) {
      return type
    }

    /** Say why nothing is listed. */
    explain(text) {
      this.shown = null
      this.list.replaceChildren(element('p', '', text))
    }

    show(variables) {
      const before = this.shown
      this.shown = new Map(variables.map((variable) => [keyOf(variable), `${variable.type} ${variable.value}`]))
      const changed = (variable) => before !== null && before.get(keyOf(variable)) !== this.shown.get(keyOf(variable))
      this.list.replaceChildren(...this.contents(variables, changed))
    }

    /** A table of variables with these rows. */
    tableOf(rows) {
      const table = element('table', 'qpyodide-variables-table')
      const widths = element('colgroup')
      widths.append(...COLUMNS.map(() => element('col')))
      const head = element('thead')
      const titles = element('tr')
      for (const column of COLUMNS) {
        const title = element('th', '', column)
        title.scope = 'col'
        titles.append(title)
      }
      head.append(titles)
      const body = element('tbody')
      body.append(...rows)
      table.append(widths, head, body)
      return table
    }

    row(variable, changed) {
      const { name, type, value } = variable
      const row = element('tr', changed(variable) ? 'qpyodide-changed' : '')
      const title = element('th', '', name)
      title.scope = 'row'
      const text = element('td', '', value)
      // Long values are cut off.
      for (const [cell, full] of [[title, name], [text, value]]) cell.title = full
      if (variable.table) {
        title.replaceChildren(this.tableLink(variable))
        row.classList.add('qpyodide-variables-link')
        row.addEventListener('click', () => this.openTable(variable))
      }
      row.append(title, element('td', '', type), text)
      return row
    }

    tableLink(variable) {
      const link = element('button', '', variable.name)
      link.type = 'button'
      link.setAttribute('aria-label', this.viewLabel(variable))
      return link
    }
  }

  /** The variables of the whole page, in a window. */
  class VariablesWindow extends VariablesView {
    constructor(engine) {
      super(engine, 'Back to all variables')
      // The environments of the page's cells, in order.
      this.environments = []
      this.dialog = new qpyodide.Dialog('qpyodide-variables', TITLE)
      this.dialog.onClose = () => this.forget()
      this.dialog.onEscape = () => {
        if (!this.table) return false
        this.backToList()
        return true
      }
      this.dialog.header.after(this.list)
      this.dialog.actions.prepend(this.pages)
      this.root = this.dialog.element
      this.home = this.dialog.closer
    }

    get isOpen() {
      return this.root.isConnected
    }

    open() {
      if (this.isOpen) return
      this.dialog.open()
      this.start()
    }

    close() {
      this.dialog.close()
    }

    title(table, nodes) {
      const { heading, header } = this.dialog
      heading.replaceChildren(...(table ? nodes : [TITLE]))
      header.replaceChildren(...(table ? [this.back] : []), heading)
    }

    viewLabel(variable) {
      return super.viewLabel(variable) + inEnvir(variable)
    }

    kindOf(table) {
      return super.kindOf(table) + inEnvir(this.table)
    }

    /** By environment, the shared one first and the others in the order of the page. */
    contents(variables, changed) {
      if (!variables.length) return [element('p', '', EMPTY)]
      const groups = new Map([['global', []], ...this.environments.map((envir) => [envir, []])])
      for (const variable of variables) {
        const { envir = 'global' } = variable
        if (!groups.has(envir)) groups.set(envir, [])
        groups.get(envir).push(variable)
      }
      const used = [...groups].filter(([, members]) => members.length)
      // Name the environments only on pages that have some.
      const named = used.length > 1 || used[0][0] !== 'global'
      return [this.tableOf(used.flatMap(([envir, members]) => {
        const rows = members.map((variable) => this.row(variable, changed))
        if (!named) return rows
        const heading = element('th', '', envir)
        heading.scope = 'rowgroup'
        heading.colSpan = COLUMNS.length
        const row = element('tr')
        row.append(heading)
        return [row, ...rows]
      }))]
    }
  }

  /** The variables of one environment, inside a cell that uses it. The button `tag` opens and closes them. */
  class CellVariables extends VariablesView {
    constructor(engine, { id, envir, tag, prepared = false, inherit = true }) {
      super(engine, 'Back to the variables')
      this.envir = envir
      // Whether the exercise has a setup, which runs only with the reader's code.
      this.prepared = prepared
      // Whether the cell can use the variables that others share.
      this.inherit = inherit
      this.home = tag
      this.root = element('div', 'qpyodide-cell-variables')
      this.root.id = id
      this.root.hidden = true
      this.root.setAttribute('role', 'group')
      this.root.setAttribute('aria-label', `Variables in ${envir}`)
      this.root.append(this.list, this.pages)
      this.root.addEventListener('keydown', (event) => {
        // The arrow keys scroll in here, and must not turn a slide as well.
        event.stopPropagation()
        if (event.key !== 'Escape') return
        if (this.table) this.backToList()
        else this.toggle()
      })
      tag.setAttribute('aria-controls', id)
      tag.setAttribute('aria-expanded', 'false')
      tag.addEventListener('click', () => this.toggle())
    }

    get isOpen() {
      return !this.root.hidden
    }

    toggle() {
      const hadFocus = this.root.contains(document.activeElement)
      this.root.hidden = this.isOpen
      this.home.setAttribute('aria-expanded', String(this.isOpen))
      if (this.isOpen) {
        this.start()
        return
      }
      this.forget()
      if (hadFocus) this.home.focus({ preventScroll: true })
    }

    /** Only an open table has a title. The list names its environment itself. */
    title(table, nodes) {
      this.header?.remove()
      if (!table) return
      this.header = element('div', 'qpyodide-cell-variables-header')
      const title = element('div', 'qpyodide-cell-variables-title')
      title.append(...nodes)
      this.header.append(this.back, title)
      this.root.prepend(this.header)
    }

    /** What the environment has, then the shared variables that the cell can use too. */
    contents(variables, changed) {
      const own = variables.filter(({ envir }) => envir === this.envir)
      const names = new Set(own.map(({ name }) => name))
      const shared = this.inherit ? variables.filter(({ envir, name }) => !envir && !names.has(name)) : []
      const nodes = [own.length ? this.tableOf(own.map((variable) => this.row(variable, changed))) : element('p', '', this.prepared ? EMPTY_PREPARED : EMPTY_CELL)]
      if (own.length) {
        // What the columns are goes without saying next to so few.
        nodes[0].tHead.className = 'qpyodide-visually-hidden'
        const line = element('p', 'qpyodide-variables-envir', 'In ')
        line.append(element('span', '', this.envir))
        nodes.unshift(line)
      }
      if (shared.length) {
        const line = element('p', 'qpyodide-variables-shared', 'Also available: ')
        shared.forEach((variable, index) => {
          if (index) line.append(', ')
          const name = variable.table ? this.tableLink(variable) : element('span', '', variable.name)
          name.title = `${variable.type} ${variable.value}`
          if (variable.table) name.addEventListener('click', () => this.openTable(variable))
          line.append(name)
        })
        nodes.push(line)
      }
      return nodes
    }
  }

  qpyodide.VariablesWindow = VariablesWindow
  qpyodide.CellVariables = CellVariables
})()
