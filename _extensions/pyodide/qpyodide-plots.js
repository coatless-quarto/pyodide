// Three or more plots in a row would fill several screens. So one of them shows, with
// small copies below it to choose from.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  const FIGURE = '.qpyodide-figure'
  const BLOCK = '.qpyodide-plots'
  const OTHER = 'qpyodide-plot-other'

  const plotsIn = (block) => [...block.querySelectorAll(FIGURE)]
  const stripOf = (block) => block.lastElementChild

  /** The image that shows in a figure, or in a block with several of them. */
  qpyodide.shownPlot = (figure) => (figure.querySelector(`${FIGURE}:not(.${OTHER})`) ?? figure).querySelector('img')

  /** A block that several plots share, which looks like a figure to everything around it. */
  function createBlock() {
    const block = document.createElement('div')
    block.className = 'qpyodide-figure qpyodide-plots'
    const strip = document.createElement('div')
    strip.className = 'qpyodide-plot-strip'
    strip.setAttribute('role', 'group')
    strip.setAttribute('aria-label', 'Plots')
    strip.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
      if (!step || event.altKey || event.ctrlKey || event.metaKey) return
      // On slides, these keys would go to another one.
      event.stopPropagation()
      event.preventDefault()
      const next = strip.children[[...strip.children].indexOf(event.target) + step]
      next?.focus()
      next?.click()
    })
    block.append(strip)
    return block
  }

  function choose(block, chosen) {
    plotsIn(block).forEach((plot, i) => {
      plot.classList.toggle(OTHER, plot !== chosen)
      stripOf(block).children[i].setAttribute('aria-pressed', plot === chosen)
    })
  }

  function addPlot(block, plot, onChoose) {
    stripOf(block).before(plot)
    const button = document.createElement('button')
    button.type = 'button'
    const image = document.createElement('img')
    image.src = plot.querySelector('img').src
    image.alt = ''
    button.append(image)
    button.addEventListener('click', () => {
      choose(block, plot)
      onChoose()
    })
    stripOf(block).append(button)
  }

  /** Show all plots of a block again, one below the other. */
  function dissolve(block) {
    for (const plot of plotsIn(block)) {
      plot.classList.remove(OTHER)
      block.before(plot)
    }
    block.remove()
  }

  /**
   * Show one plot at a time where at least so many follow each other. Plots can still
   * be added after that, so this looks for new ones each time.
   */
  qpyodide.groupPlots = function groupPlots(output, { least = 3, onChoose = () => {} } = {}) {
    const rows = [[]]
    for (const child of output.children) {
      if (child.matches(FIGURE)) rows.at(-1).push(child)
      else if (rows.at(-1).length) rows.push([])
    }

    for (const row of rows) {
      let block = row.find((figure) => figure.matches(BLOCK))
      const added = row.filter((figure) => figure !== block)
      const count = added.length + (block ? plotsIn(block).length : 0)
      if (count < least) {
        if (block) dissolve(block)
        continue
      }
      if (!added.length) continue

      const chosen = block ? plotsIn(block).find((plot) => !plot.classList.contains(OTHER)) : added[0]
      if (!block) {
        block = createBlock()
        added[0].before(block)
      }
      for (const plot of added) addPlot(block, plot, onChoose)
      choose(block, chosen);
      [...stripOf(block).children].forEach((button, i) => {
        button.title = `Show plot ${i + 1} of ${count}`
        button.setAttribute('aria-label', button.title)
      })
    }
  }
})()
