// quarto-pyodide startup: builds the page's cells from the filter's config,
// starts Python in its worker, and runs setup, output and autorun cells.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  // The icons on buttons.
  const FONT_AWESOME = {
    href: 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css',
    properties: {
      integrity: 'sha512-SnH5WK+bZxgPHs44uWIX+LLJAJ9/2PkPKZ5QiAj6Ta86w+fsb2TkcmfRyVX3pBnMFcV7oQPJkl9QevSCWr3W6A==',
      crossOrigin: 'anonymous',
      referrerPolicy: 'no-referrer',
    },
  }

  qpyodide.startup = function startup(config, { doc = document, createEngine = (opts) => new qpyodide.PyodideEngine(opts) } = {}) {
    const status = qpyodide.status
    // The filter stores each source as a JSON string.
    const source = (id) => {
      const text = doc.getElementById(id)?.textContent
      return text ? JSON.parse(text) : ''
    }

    const engine = createEngine({
      indexURL: new URL(config.indexURL, doc.baseURI).href,
      homeDir: config.homeDir,
      packages: Array.isArray(config.packages) ? config.packages : [],
      workerSource: source('qpyodide-worker-source'),
      runtimeSource: source('qpyodide-python-runtime'),
      // Only pages with exercises have it.
      exercisesSource: source('qpyodide-python-exercises'),
    })

    const panel = new qpyodide.PagePanel({ engine, placement: config.panel, onTools: status.offerTools })
    panel.mount()
    qpyodide.loadStylesheet(FONT_AWESOME.href, FONT_AWESOME.properties).catch((error) => console.warn(`quarto-pyodide: ${error.message}`))

    status.mount({
      // The panel says the same, so the title line is for pages without one.
      showStartupMessage: config.showStartupMessage ?? !panel.visible,
      showHeaderMessage: config.showHeaderMessage === true,
      isolated: engine.canInterrupt,
    })
    const progress = (message) => {
      status.progress(message)
      panel.progress(message)
      tellCells(message)
    }
    qpyodide.watchTheme(doc)

    const cells = (config.cells || []).map((cellData) => {
      const cell = qpyodide.createCell(cellData, engine, config)
      const location = doc.getElementById(`qpyodide-insertion-location-${cellData.id}`)
      location?.replaceChildren(cell.element)
      return cell
    })
    panel.watch(cells)
    // Only interactive cells have a place to say so.
    const tellCells = (news) => cells.forEach((cell) => cell.showStartup?.(news))

    const context = (cell) => cell.options.context
    const startupCells = cells.filter(
      (cell) => context(cell) === 'setup' || context(cell) === 'output' || cell.options.autorun === 'true',
    )

    // Startup runs that have not finished yet, or that a restart cut short,
    // by cell. A restart runs these again along with every setup cell.
    const owed = new Map()

    // Queue startup runs in document order; each one names its place in the
    // header as it starts.
    const queueStartup = (list, front) => {
      const handles = []
      list.forEach((cell, index) => {
        const handle = cell.runStartup({
          front,
          onStart: () => progress(`Running setup cells (${index + 1} of ${list.length})`),
        })
        if (!handle) return
        handles.push(handle)
        owed.set(cell, handle)
        handle.done.then((result) => {
          if (owed.get(cell) === handle && !result.restarted) owed.delete(cell)
        })
      })
      return handles
    }

    // After a restart: withdraw the startup runs still queued for the old
    // worker, then queue setup cells and anything still owed afresh, in
    // document order, so that Ready waits for all of them.
    const requeueStartup = () => {
      const again = startupCells.filter((cell) => context(cell) === 'setup' || owed.has(cell))
      for (const handle of owed.values()) handle.stop()
      owed.clear()
      return queueStartup(again, true)
    }

    // Every ready event gets a number. Only the latest may report Ready, so
    // runs ended by a restart cannot announce the worker they belonged to.
    let generation = 0
    let initialHandles = []

    engine.on('status', progress)
    engine.on('fatal', (reason) => {
      status.fatal(reason)
      panel.fatal(reason)
      tellCells('')
    })
    engine.on('restarting', () => {
      generation += 1
      qpyodide.history.restarted()
      progress('Restarting Python…')
      panel.restarting()
    })
    engine.on('ready', (info, { restarted }) => {
      const current = ++generation
      const handles = restarted ? requeueStartup() : null
      // Startup runs are queued right after start(), so read them a turn later.
      Promise.resolve()
        .then(() => Promise.all((handles || initialHandles).map((handle) => handle.done)))
        .then(() => {
          if (current !== generation) return
          status.ready(info.pythonVersion, info.failedPackages)
          panel.ready(info.pythonVersion, info.failedPackages)
          tellCells('')
          if (info.failedPackages.length) {
            console.warn(`quarto-pyodide: couldn't install these packages: ${info.failedPackages.join(', ')}`)
          }
        })
    })

    progress('Loading Python…')
    engine.start()
    initialHandles = queueStartup(startupCells, false)

    qpyodide.page = { engine, cells }
    return qpyodide.page
  }

  const config = globalThis.qpyodideConfig
  if (config?.isolationWorker) {
    // A page that is about to reload has no use for Python.
    qpyodide.isolate(config.isolationWorker).then((reloading) => {
      if (!reloading) qpyodide.startup(config)
    })
  } else if (config) {
    qpyodide.startup(config)
  }
})()
