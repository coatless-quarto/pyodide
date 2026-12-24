// Help pages: what `help()` shows, which can be longer than ten slides as text. Python
// sends the sections, and here they become tabs on slides and parts to unfold on pages.
// If a cell only shows help, it opens there. Next to other results it is one line, which
// opens it in place, or in a window where there is no room for that.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const ICON = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1 2.8c.9-.4 2-.6 3.2-.6 1.4 0 2.7.3 3.8 1v10.6c-1.1-.7-2.4-1-3.8-1-1.2 0-2.3.2-3.2.6zM15 2.8c-.9-.4-2-.6-3.2-.6-1 0-1.9.2-2.7.5v10.5c.8-.3 1.7-.4 2.7-.4 1.2 0 2.3.2 3.2.6z"/></svg>'

  // What readers look for first.
  const FIRST = ['Description', 'Usage']
  // How many parameters a page shows without unfolding them, also on a phone.
  const FEW = 6
  const FEW_ON_PHONES = 1
  const PHONE = '(max-width: 480px)'
  // How high tabs are, if there is room, on slides that scroll and at least.
  const HIGHEST = 330
  const LOWEST = 120

  let count = 0

  function element(tag, className, ...contents) {
    const node = document.createElement(tag)
    if (className) node.className = className
    node.append(...contents)
    return node
  }

  /** Text with `code` between backticks. */
  const inline = (text) => text.split(/(`[^`]+`)/).filter(Boolean)
    .map((piece) => (/^`[^`]+`$/.test(piece) ? element('code', '', piece.slice(1, -1)) : piece))

  /** One part of a section. qpyodide_help.py says which there are. */
  function partNode(part) {
    if (part.code !== undefined) return element('pre', '', element('code', '', part.code))
    if (part.items) return element('ul', '', ...part.items.map((item) => element('li', '', ...inline(item))))
    if (part.list) {
      return element('dl', '', ...part.list.map(({ name, type, parts }) => element(
        'div', '',
        element('dt', '', element('code', '', name)),
        element('dd', '', ...(type ? [element('div', 'qpyodide-doc-type', ...inline(type))] : []), ...parts.map(partNode)),
      )))
    }
    return element('p', '', ...inline(part.text))
  }

  const withTitle = ({ name, nodes }) => [element('h5', '', name), ...nodes]

  /** Lay out sections one below the other, with most of them folded. */
  function foldable(sections) {
    const few = globalThis.matchMedia?.(PHONE).matches ? FEW_ON_PHONES : FEW
    const isShown = ({ name, parts }) => FIRST.includes(name)
      || (name === 'Parameters' && parts.reduce((sum, { list }) => sum + (list?.length ?? 0), 0) <= few)
    return sections.flatMap((section) => (isShown(section)
      ? withTitle(section)
      : [element('details', '', element('summary', '', section.name), ...section.nodes)]))
  }

  // Sets the height of each panel with tabs.
  const levels = new WeakMap()

  /** Lay out sections as tabs. */
  function tabbed(sections, id) {
    const isFirst = ({ name }) => FIRST.includes(name)
    const pages = [{ name: 'Overview', nodes: sections.filter(isFirst).flatMap(withTitle) }, ...sections.filter((section) => !isFirst(section))]
      .filter(({ nodes }) => nodes.length)
    const list = element('div', 'qpyodide-doc-tabs')
    list.setAttribute('role', 'tablist')
    const panel = element('div', 'qpyodide-doc-panel')
    panel.id = `${id}-panel`
    panel.tabIndex = 0
    panel.setAttribute('role', 'tabpanel')

    let current = 0
    const pick = (index) => {
      current = index
      ;[...list.children].forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index))
        tab.tabIndex = i === index ? 0 : -1
      })
      panel.setAttribute('aria-labelledby', list.children[index].id)
      panel.replaceChildren(...pages[index].nodes)
      panel.scrollTop = 0
    }
    pages.forEach(({ name }, i) => {
      const tab = element('button', '', name)
      tab.type = 'button'
      tab.id = `${id}-tab-${i + 1}`
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-controls', panel.id)
      tab.addEventListener('click', () => pick(i))
      list.append(tab)
    })
    list.addEventListener('keydown', (event) => {
      const next = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: pages.length - 1 }[event.key]
      if (next === undefined) return
      event.preventDefault()
      pick((next + pages.length) % pages.length)
      list.children[current].focus()
    })
    pick(0)

    // All tabs are as high as the longest, so that nothing moves from one to the next.
    levels.set(panel, (room) => {
      const [shown, top] = [current, panel.scrollTop]
      panel.style.height = ''
      const heights = pages.map((_, i) => {
        pick(i)
        return panel.scrollHeight
      })
      pick(shown)
      panel.scrollTop = top
      panel.style.height = `${Math.min(Math.max(...heights) + 2, room)}px`
    })
    return [list, panel]
  }

  /**
   * Give the open help in a cell its height, out of the room that `measure` finds for
   * it while it takes none itself.
   */
  qpyodide.fitHelp = function fitHelp(root, measure = () => HIGHEST) {
    const panel = root.querySelector('.qpyodide-doc:not([hidden]) > .qpyodide-doc-panel')
    if (!panel) return
    panel.style.height = '0px'
    levels.get(panel)(Math.max(LOWEST, measure()))
  }

  /** Open help in a window. It goes back to its place afterwards. */
  function openWindow({ title, source }, body, opener) {
    const dialog = new qpyodide.Dialog('qpyodide-help-window', '')
    dialog.heading.append(title, ' ', element('small', '', source))
    dialog.element.classList.add('qpyodide-doc-window')

    // The help is long, so the button to close it is at the top, and leaves the focus to the tabs.
    dialog.closer.className = 'qpyodide-doc-close'
    dialog.closer.textContent = '×'
    dialog.closer.setAttribute('aria-label', 'Close')
    dialog.closer.autofocus = false
    dialog.header.append(dialog.closer)
    dialog.actions.replaceWith(body)

    dialog.element.addEventListener('click', (event) => {
      const { left, right, top, bottom } = dialog.element.getBoundingClientRect()
      const isInside = event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom
      if (event.target === dialog.element && !isInside) dialog.close()
    })
    dialog.onClose = () => opener.focus()
    // As large as the slides are, which this isn't one of.
    const scale = globalThis.Reveal?.getScale?.() ?? 1
    dialog.element.style.fontSize = `${Math.max(16, Math.min(28, 20 * scale))}px`
    dialog.open()
    body.querySelector('[role=tab]')?.focus()
  }

  /**
   * Lay out a help page: `open` from the start, or only its title. It goes on a `slide`
   * or on a page, or into a `window` that its title opens. `onToggle` hears of changes.
   */
  qpyodide.helpPage = function helpPage(help, { open = false, slide = false, window = false, onToggle } = {}) {
    count += 1
    const id = `qpyodide-doc-${count}`
    const sections = help.sections.map((section) => ({ ...section, nodes: section.parts.map(partNode) }))
    const body = element('div', 'qpyodide-doc', ...(slide ? tabbed(sections, id) : foldable(sections)))
    body.id = id
    // Keys are for the help, not for the slides or the page. A window sees to that itself.
    if (!window) body.addEventListener('keydown', (event) => event.stopPropagation())

    const say = element('span', 'qpyodide-doc-toggle', 'Show help')
    const row = element('button', 'qpyodide-doc-row')
    row.type = 'button'
    row.innerHTML = ICON
    row.append(element('strong', '', help.title), ' ', element('span', 'qpyodide-doc-source', help.source), ' ', say)
    // Slides would move on at the space bar.
    row.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
    })

    const item = element('div', 'qpyodide-doc-item', row)
    if (window) {
      row.setAttribute('aria-haspopup', 'dialog')
      row.addEventListener('click', () => openWindow(help, body, row))
      return item
    }
    const show = (isOpen) => {
      body.hidden = !isOpen
      row.setAttribute('aria-expanded', String(isOpen))
      say.innerHTML = isOpen ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>' : 'Show help'
      row.title = isOpen ? 'Close the help' : ''
    }
    row.setAttribute('aria-controls', id)
    row.addEventListener('click', () => {
      show(body.hidden)
      onToggle?.()
    })
    item.append(body)
    show(open)
    return item
  }
})()
