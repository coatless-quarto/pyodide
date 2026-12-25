// Slides don't scroll. So plots take the room that is left on theirs: below the code, or
// next to it if that makes them larger. What still doesn't fit scrolls inside the cell.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  // How much of a slide stays free below everything, and how far plots are apart.
  const MARGIN = 18
  const GAP = 12
  // Smaller plots are hard to read, and shorter output or cells hard to scroll.
  const SMALLEST_PLOT = 240
  const SMALLEST_OUTPUT = 80
  const SMALLEST_CELL = 160
  // How much of a cell the code takes at least and at most with plots next to it.
  const NARROWEST = 0.36
  const WIDEST = 0.58

  const SHAPES = ['qpyodide-beside', 'qpyodide-output-scrolls', 'qpyodide-cell-scrolls']

  /**
   * How large plots can be in a room, compared to how large they are, and in how many
   * columns. Those that follow each other without anything in between are a group, and
   * share its rows. Each row needs some `more` height, such as for captions.
   */
  function bestFor({ groups, more = 0, ...room }, { width, height }) {
    let best = { scale: 0, columns: 1 }
    for (let columns = 1; columns <= Math.max(...groups); columns++) {
      const rows = groups.reduce((sum, plots) => sum + Math.ceil(plots / columns), 0)
      const scale = Math.min(
        1,
        (room.width - GAP * (columns - 1)) / (columns * width),
        (room.height - more * rows) / (rows * height),
      )
      if (scale > best.scale) best = { scale, columns }
    }
    return best
  }

  /**
   * Choose where plots of a `width` and `height` go: in the room `below` the code, or
   * in the one `beside` it, if there is any. Rooms have a width and a height as well,
   * and in `groups` the number of plots in each group.
   */
  qpyodide.arrangePlots = function arrangePlots({ below, beside, ...plots }) {
    const stacked = bestFor(below, plots)
    const next = beside ? bestFor(beside, plots) : { scale: 0 }
    const isBeside = next.scale > stacked.scale * 1.1
    const { scale, columns } = isBeside ? next : stacked
    const { width } = isBeside ? beside : below
    const smallest = Math.min(1, Math.min(SMALLEST_PLOT, width) / plots.width)
    if (scale >= smallest) return { beside: isBeside, scale, columns }
    // The output scrolls, and only so many plots of that size go next to each other.
    const fitting = Math.max(1, Math.floor((width + GAP) / (smallest * plots.width + GAP)))
    return { beside: isBeside, scale: smallest, columns: Math.min(columns, fitting) }
  }

  /**
   * Where something starts, counted from the top of its slide. Slides that are on
   * their way in are moved and turned, which this doesn't notice.
   */
  function startOf(node, slide) {
    let start = 0
    for (let at = node; at && at !== slide; at = at.offsetParent) start += at.offsetTop
    return start
  }

  const endOf = (node, slide) => startOf(node, slide) + node.offsetHeight

  /** Where a cell ends, with everything that comes after it on the slide. */
  function endWithRest(cell, slide) {
    let end = endOf(cell, slide)
    for (let at = cell; at !== slide; at = at.parentElement) {
      for (let next = at.nextElementSibling; next; next = next.nextElementSibling) {
        if (!next.offsetHeight || ['absolute', 'fixed'].includes(getComputedStyle(next).position)) continue
        // Columns are next to each other, not below.
        if (startOf(next, slide) >= endOf(at, slide) - 1) end = Math.max(end, endOf(next, slide))
      }
    }
    return end
  }

  /**
   * How high the things on a slide can be. Phones show a deck as one long page,
   * with room below each slide. Notes at the bottom of a slide keep theirs.
   */
  function heightOf(slide) {
    let height = globalThis.Reveal.getComputedSlideSize().height
    const page = slide.closest('.scroll-page-sticky')
    if (page) {
      const { top, width } = slide.getBoundingClientRect()
      height = (page.getBoundingClientRect().bottom - top) / (width / slide.offsetWidth)
    }
    for (const note of slide.querySelectorAll(':scope > aside:not(.notes)')) {
      if (note.offsetHeight && getComputedStyle(note).position === 'absolute') height = Math.min(height, note.offsetTop)
    }
    return height - MARGIN
  }

  /** How wide the code of a cell and its text are, with the line numbers and a scroll bar. */
  function textWidth({ editor, output }) {
    const font = editor?.getOption(globalThis.monaco.editor.EditorOption.fontInfo)
    const printed = [...output.querySelectorAll('pre')].map((pre) => pre.textContent)
    const lines = [editor?.getValue() ?? '', ...printed].flatMap((text) => text.split('\n'))
    const longest = Math.max(...lines.map((line) => line.length)) * (font?.typicalHalfwidthCharacterWidth ?? GAP)
    return longest + (editor?.getLayoutInfo().contentLeft ?? 40) + 28
  }

  // How large the author wants each plot to be.
  const wanted = new WeakMap()

  /** Give plots a part of the `sizes` they had, or without those the size that the author wants. */
  function resize(plots, sizes, scale) {
    plots.forEach((plot, i) => {
      if (!wanted.has(plot)) wanted.set(plot, [plot.style.width, plot.style.height])
      const [width, height] = wanted.get(plot)
      plot.style.width = sizes ? `${Math.floor(sizes[i].width * scale)}px` : width
      plot.style.height = sizes && height ? `${Math.floor(sizes[i].height * scale)}px` : height
    })
  }

  // Plots leave a mark in the output while they are next to the code.
  const marks = new WeakMap()

  function putBeside({ output }, figures) {
    const area = document.createElement('div')
    area.className = 'qpyodide-output-plots'
    for (const figure of figures) {
      marks.set(figure, document.createComment(''))
      figure.replaceWith(marks.get(figure))
      area.append(figure)
    }
    output.after(area)
  }

  function putBack({ element }) {
    const area = element.querySelector('.qpyodide-output-plots')
    for (const figure of [...(area?.children ?? [])]) marks.get(figure).replaceWith(figure)
    area?.remove()
  }

  /** Take away the plots next to the code, and hold their place until the next ones. */
  qpyodide.clearPlots = function clearPlots({ element }) {
    const area = element.querySelector('.qpyodide-output-plots')
    if (!area) return
    area.style.minHeight = `${area.offsetHeight}px`
    area.replaceChildren()
  }

  const SCROLLS = '.qpyodide-output-scrolls, .qpyodide-cell-scrolls'

  /**
   * Whether text can go on without a new layout during a run: if it scrolls, or still
   * has the room that the run before had. Plots often come last, and get theirs then.
   */
  function hasRoom({ element, output }) {
    if (output.querySelector(':scope > .qpyodide-figure')) return false
    return element.matches(SCROLLS) || output.offsetHeight <= parseFloat(output.style.minHeight || 0)
  }

  /** Put plots into rows of so many. */
  function setColumns({ output }, figures, columns) {
    output.classList.toggle('qpyodide-columns', columns > 1)
    output.style.setProperty('--qpyodide-columns', columns - 1)
    let place = 0
    for (const figure of figures) {
      place = figures.includes(figure.previousElementSibling) ? place + 1 : 0
      figure.classList.toggle('qpyodide-figure-next', place % columns > 0)
    }
  }

  // Cells to look at before the page is drawn again, and once their slide shows.
  const changed = new Set()
  const waiting = new Set()

  /**
   * Fit a cell on its slide after a change, before the page is drawn again.
   */
  qpyodide.fitCell = function fitCell(cell) {
    // One that fills the window has the room it needs.
    if (cell.element.matches('.qpyodide-expanded')) {
      layOutAsOnPage(cell)
      return
    }
    if (!changed.size) requestAnimationFrame(fitChanged)
    changed.add(cell)
  }

  function fitChanged() {
    const cells = [...changed]
    changed.clear()
    for (const cell of cells) {
      cell.renderer.flush()
      if (cell.pending && hasRoom(cell)) continue
      const slide = cell.element.closest('section')
      const isHidden = !slide || !globalThis.Reveal?.isReady?.() || !cell.element.offsetHeight
      waiting[isHidden ? 'add' : 'delete'](cell)
      if (isHidden) continue
      if (['auto', 'scroll'].includes(getComputedStyle(slide).overflowY)) {
        // Authors can let a slide scroll.
        cell.groupPlots()
        qpyodide.fitHelp(cell.output)
        continue
      }

      fit(cell, slide, heightOf(slide))
      // The slide is centered around what was on it before.
      if (slide.matches('.center') || globalThis.Reveal.getConfig().center) globalThis.Reveal.layout()
      watch(cell)
    }
  }

  /** Say how a cell is laid out: with classes from the style sheet, or as on a page. */
  function shapeCell({ element, editor }, ...names) {
    element.classList.remove(...SHAPES)
    element.classList.add(...names)
    // Otherwise the editor only notices later, and may then need more lines.
    editor?.layout()
  }

  /** Start from how the cell would be on a page. Returns its figures, and the plot that shows in each. */
  function layOutAsOnPage(cell) {
    const { output } = cell
    // A run holds the height of the one before, so that pages don't jump.
    output.style.minHeight = ''
    putBack(cell)
    cell.groupPlots()
    shapeCell(cell)
    const figures = [...output.querySelectorAll(':scope > .qpyodide-figure')]
    const plots = figures.map(qpyodide.shownPlot)
    setColumns(cell, figures, 1)
    resize(plots)
    return { figures, plots }
  }

  /** Fit a cell into the height that there is on its slide. */
  function fit(cell, slide, height) {
    const { element, output } = cell
    const code = element.querySelector('.qpyodide-editor')
    const missing = () => endWithRest(element, slide) - height
    const shape = (...names) => shapeCell(cell, ...names)

    const { figures, plots } = layOutAsOnPage(cell)
    qpyodide.fitHelp(output, () => -missing())
    if (missing() <= 0) return

    let beside = false
    if (plots.length) {
      const sizes = plots.map((plot) => ({ width: plot.offsetWidth, height: plot.offsetHeight }))
      const largest = { width: Math.max(...sizes.map(({ width }) => width)), height: Math.max(...sizes.map(({ height }) => height)) }
      const groups = figures.reduce((counts, figure) => {
        if (figures.includes(figure.previousElementSibling)) counts.push(counts.pop() + 1)
        else counts.push(1)
        return counts
      }, [])
      const more = Math.max(...figures.map((figure, i) => figure.offsetHeight - sizes[i].height))
      const { paddingLeft, paddingRight } = getComputedStyle(figures[0])

      // See how much room everything else takes.
      figures.forEach((figure) => { figure.hidden = true })
      const below = {
        width: output.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
        height: -missing(),
        more,
        groups,
      }
      const width = Math.min(element.clientWidth * WIDEST, Math.max(element.clientWidth * NARROWEST, textWidth(cell)))
      const after = endWithRest(element, slide) - endOf(output, slide)
      const next = code && {
        width: element.clientWidth - width - 2 * GAP - 2,
        height: height - after - startOf(code, slide),
        more: more + GAP,
        groups: [plots.length],
      }
      figures.forEach((figure) => { figure.hidden = false })

      const arranged = qpyodide.arrangePlots({ ...largest, below, beside: next })
      beside = arranged.beside
      element.style.setProperty('--qpyodide-code-width', `${Math.floor(width)}px`)
      if (beside) {
        putBeside(cell, figures)
        shape('qpyodide-beside')
      } else {
        setColumns(cell, figures, arranged.columns)
      }
      resize(plots, sizes, arranged.scale)
    }

    const over = missing()
    if (over <= 0) return
    // The code stays in view while the output scrolls, if there is room for both.
    const start = startOf(beside ? code : output, slide)
    const area = element.querySelector('.qpyodide-output-plots')
    const room = Math.max(endOf(output, slide), area ? endOf(area, slide) : 0) - start - over
    const textRoom = room - (startOf(output, slide) - start)
    const scrolls = textRoom >= Math.min(SMALLEST_OUTPUT, output.offsetHeight)
    if (beside && !scrolls) putBack(cell)
    element.style.setProperty('--qpyodide-room', `${Math.floor(scrolls ? room : Math.max(SMALLEST_CELL, element.offsetHeight - over))}px`)
    element.style.setProperty('--qpyodide-text-room', `${Math.floor(textRoom)}px`)
    shape(...(scrolls ? [...(beside ? ['qpyodide-beside'] : []), 'qpyodide-output-scrolls'] : ['qpyodide-cell-scrolls']))
  }

  // Charts and tables may only get their height once they have loaded. Whatever
  // scrolls already has room for that.
  const watched = new WeakSet()
  function watch(cell) {
    if (watched.has(cell) || !globalThis.ResizeObserver) return
    watched.add(cell)
    new ResizeObserver(() => {
      const { element } = cell
      const slide = element.closest('section')
      if (cell.pending || !slide || !element.offsetHeight || element.matches(SCROLLS)) return
      if (endWithRest(element, slide) > heightOf(slide)) qpyodide.fitCell(cell)
    }).observe(cell.output)
  }

  // Cells can run while another slide shows.
  const fitWaiting = () => [...waiting].forEach((cell) => qpyodide.fitCell(cell))
  document.addEventListener('ready', fitWaiting)
  document.addEventListener('slidechanged', fitWaiting)
})()
