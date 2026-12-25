import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

class FakeEngine {
  constructor(opts) {
    this.opts = opts
    this.calls = []
    this.listeners = {}
    this.state = 'idle'
    this.canInterrupt = false
    this.started = 0
    this.restarts = 0
  }

  on(event, handler) {
    ;(this.listeners[event] ||= []).push(handler)
    return this
  }

  emit(event, ...args) {
    for (const handler of this.listeners[event] || []) handler(...args)
  }

  start() {
    this.started += 1
    this.state = 'starting'
  }

  restart() {
    this.restarts += 1
  }

  startOnUse(onFirstUse) {
    this.use = onFirstUse
  }

  run(code, options, handlers = {}, extra = {}) {
    const call = { code, options, handlers, extra }
    call.done = new Promise((resolve) => {
      call.resolve = resolve
    })
    this.calls.push(call)
    // Like the real engine for a run that has not started: it leaves the
    // queue and finishes as stopped, synchronously.
    const stop = () => {
      call.stopped = true
      finish(call, STOPPED)
    }
    return { id: this.calls.length, stop, done: call.done }
  }
}

const OK = { ok: true, error: null, stopped: false, restarted: false, elapsedMs: 1 }
const STOPPED = { ok: false, error: null, stopped: true, restarted: false, elapsedMs: 0 }
const RESTARTED = { ok: false, error: null, stopped: true, restarted: true, elapsedMs: 0 }
const INFO = { pyodideVersion: '314.0.8', pythonVersion: '3.14.2', failedPackages: [] }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function finish(call, result = OK) {
  if (call.finished) return
  call.finished = true
  call.handlers.onDone?.(result)
  call.resolve(result)
}

const cell = (id, context, extra = {}) => ({
  id,
  code: `code_${id}`,
  options: {
    context,
    autorun: context === 'interactive' ? 'false' : 'true',
    label: `unnamed-chunk-${id}`,
    results: 'markup',
    output: 'true',
    warning: 'true',
    message: 'true',
    'read-only': 'false',
    ...extra,
  },
})

const BODY = (ids) => `
  <header id="title-block-header"><h1>Page</h1></header>
  <main id="quarto-document-content">
    ${ids.map((id) => `<div id="qpyodide-insertion-location-${id}"><pre>code</pre></div>`).join('\n')}
  </main>
  <script type="application/json" id="qpyodide-worker-source">  "WORKER\\nSOURCE \\u003c/script>"</script>
  <script type="application/json" id="qpyodide-python-runtime">
    "RUNTIME\\n  SOURCE"
  </script>
  <script type="application/json" id="qpyodide-python-help">"HELP"</script>
  <script type="application/json" id="qpyodide-python-exercises">"EXERCISES"</script>`

const FILES = [
  'qpyodide-output.js',
  'qpyodide-plots.js',
  'qpyodide-theme.js',
  'qpyodide-editor.js',
  'qpyodide-status.js',
  'qpyodide-dialog.js', 'qpyodide-history.js', 'qpyodide-variables.js',
  'qpyodide-panel.js',
  'qpyodide-cells.js',
  'qpyodide-startup.js',
]

describe('startup', () => {
  let ctx
  let engine
  let warnings

  const start = (cells, overrides = {}, hidden = '') => {
    const body = BODY(cells.map((c) => c.id))
    ctx = loadBrowserScripts(FILES, {
      bodyHtml: hidden ? `<${hidden} hidden>${body}</${hidden}>` : body,
      globals: {
        IntersectionObserver: class { observe() {} unobserve() {} },
      },
    })
    warnings = []
    ctx.console.warn = (...args) => warnings.push(args.join(' '))
    const config = {
      indexURL: 'https://cdn.example/pyodide/v314.0.8/full/',
      homeDir: '/home/pyodide',
      packages: ['attrs'],
      showStartupMessage: true,
      showHeaderMessage: false,
      cells,
      ...overrides,
    }
    const result = ctx.qpyodide.startup(config, {
      createEngine: (opts) => {
        engine = new FakeEngine(opts)
        return engine
      },
    })
    return result
  }

  const header = () => ctx.document.getElementById('qpyodide-status-message-text').textContent.trim()

  const DOC = [
    cell(1, 'interactive'),
    cell(2, 'setup'),
    cell(3, 'interactive', { autorun: 'true' }),
    cell(4, 'output'),
    cell(5, 'setup'),
  ]

  it('passes the engine its options and sources, then starts it', () => {
    start(DOC)
    expect(engine.opts).toMatchObject({
      indexURL: 'https://cdn.example/pyodide/v314.0.8/full/',
      homeDir: '/home/pyodide',
      packages: ['attrs'],
      workerSource: 'WORKER\nSOURCE </script>',
      runtimeSource: 'RUNTIME\n  SOURCE',
      helpSource: 'HELP',
      exercisesSource: 'EXERCISES',
    })
    expect(engine.started).toBe(1)
  })

  it.each([
    ['auto', cell(1, 'interactive'), true, true],
    ['auto', cell(1, 'interactive'), false, false],
    ['true', cell(1, 'interactive'), false, true],
    ['false', cell(1, 'interactive'), true, false],
    ['true', cell(1, 'interactive', { autorun: 'true' }), true, false],
    ['true', cell(1, 'output'), true, false],
    ['true', cell(1, 'setup'), true, false],
  ])('with load-on-demand %s and the cell %o, hidden: %s, waits: %s', (loadOnDemand, only, hidden, waits) => {
    start([only], { loadOnDemand }, hidden && 'div')
    expect(engine.started).toBe(waits ? 0 : 1)
    if (!waits) return
    expect(header()).toBe('Loads when you run code')
    engine.use()
    expect(engine.started).toBe(1)
    expect(header()).toBe('Loading Python…')
  })

  it("doesn't wait on slides, which hide those that aren't showing", () => {
    start([cell(1, 'interactive')], { loadOnDemand: 'auto' }, 'section')
    expect(engine.started).toBe(1)
  })

  it('puts each cell into its insertion location, in place of the plain code', () => {
    const { cells } = start(DOC)
    expect(cells).toHaveLength(5)
    for (const { id } of DOC) {
      const location = ctx.document.getElementById(`qpyodide-insertion-location-${id}`)
      expect(location.children).toHaveLength(1)
    }
    expect(ctx.document.querySelector('#qpyodide-insertion-location-1 #qpyodide-interactive-area-1')).not.toBe(null)
    expect(ctx.document.querySelector('#qpyodide-insertion-location-2 #qpyodide-setup-area-2')).not.toBe(null)
    expect(ctx.document.querySelector('#qpyodide-insertion-location-4 #qpyodide-output-area-4')).not.toBe(null)
  })

  it('mounts the status header and the history links', () => {
    start(DOC)
    expect(header()).toBe('Loading Python…')
    expect(ctx.document.getElementById('qpyodide-view-history')).not.toBe(null)
    ctx.document.getElementById('qpyodide-restart').click()
    expect(engine.restarts).toBe(1)
  })

  it('tells the cells that wait for Python what it is doing', async () => {
    const { cells } = start([cell(1, 'interactive')])
    cells[0].run()
    engine.calls[0].handlers.onQueued(0)
    const line = () => cells[0].activityMessage.textContent
    expect(line()).toBe('Loading Python… Runs when ready.')
    engine.emit('status', 'Installing numpy')
    expect(line()).toBe('Installing numpy Runs when ready.')
    engine.emit('ready', INFO, { restarted: false })
    await settle()
    expect(line()).toBe('Queued next in line')
    engine.emit('restarting')
    expect(line()).toBe('Restarting Python… Runs when ready.')
    expect(cells[0].element.hasAttribute('data-starting')).toBe(true)
    engine.emit('fatal', 'Failed to fetch')
    expect(cells[0].element.hasAttribute('data-starting')).toBe(false)
  })

  it('queues setup, output and autorun cells in document order, and not plain interactive cells', () => {
    start(DOC)
    expect(engine.calls.map((c) => c.code)).toEqual(['code_2', 'code_3', 'code_4', 'code_5'])
    expect(engine.calls.every((c) => !c.extra.front)).toBe(true)
  })

  it('re-emits engine status messages in the header', () => {
    start(DOC)
    engine.emit('status', 'Starting Python…')
    expect(header()).toBe('Starting Python…')
  })

  it('shows Running setup cells (1 of 2) as the first startup run starts', () => {
    start([cell(1, 'setup'), cell(2, 'output')])
    engine.calls[0].handlers.onStart()
    expect(header()).toBe('Running setup cells (1 of 2)')
    finish(engine.calls[0])
    engine.calls[1].handlers.onStart()
    expect(header()).toBe('Running setup cells (2 of 2)')
  })

  it('shows Ready with the Python version only after startup runs finish', async () => {
    start([cell(1, 'setup'), cell(2, 'output')])
    engine.state = 'ready'
    engine.emit('ready', INFO, { restarted: false })
    await settle()
    expect(header()).not.toContain('Ready')
    finish(engine.calls[0])
    await settle()
    expect(header()).not.toContain('Ready')
    finish(engine.calls[1])
    await settle()
    expect(header()).toBe('Ready (version 3.14.2)')
  })

  it('shows Ready at once when there are no startup runs', async () => {
    start([cell(1, 'interactive')])
    engine.emit('ready', INFO, { restarted: false })
    await settle()
    expect(header()).toBe('Ready (version 3.14.2)')
  })

  it('reports packages that could not be installed', async () => {
    start([cell(1, 'interactive')])
    engine.emit('ready', { ...INFO, failedPackages: ['nope'] }, { restarted: false })
    await settle()
    expect(header()).toBe("Ready (version 3.14.2). Couldn't install: nope")
    expect(warnings.join('\n')).toContain('nope')
  })

  it('queues setup cells again at the front after a restart, in document order', async () => {
    start(DOC)
    engine.calls.slice().forEach((call) => finish(call))
    engine.emit('ready', INFO, { restarted: false })
    await settle()
    const before = engine.calls.length

    engine.emit('restarting')
    expect(header()).toBe('Restarting Python…')
    engine.emit('ready', INFO, { restarted: true })
    const again = engine.calls.slice(before)
    expect(again.map((c) => c.code)).toEqual(['code_2', 'code_5'])
    expect(again.every((c) => c.extra.front === true)).toBe(true)

    again[0].handlers.onStart()
    expect(header()).toBe('Running setup cells (1 of 2)')
    again.forEach((call) => finish(call))
    await settle()
    expect(header()).toBe('Ready (version 3.14.2)')
  })

  it('a restart before the first Ready runs the startup cells again in order, then reports Ready', async () => {
    start([cell(1, 'setup'), cell(2, 'setup'), cell(3, 'output')])
    const first = engine.calls.slice()
    engine.emit('restarting')
    engine.emit('ready', INFO, { restarted: true })
    expect(first.every((call) => call.stopped)).toBe(true)
    const again = engine.calls.slice(first.length)
    expect(again.map((call) => call.code)).toEqual(['code_1', 'code_2', 'code_3'])
    expect(again.every((call) => call.extra.front === true)).toBe(true)
    await settle()
    expect(header()).not.toContain('Ready')
    again.forEach((call, index) => {
      call.handlers.onStart()
      expect(header()).toBe(`Running setup cells (${index + 1} of 3)`)
      finish(call)
    })
    await settle()
    expect(header()).toBe('Ready (version 3.14.2)')
  })

  it('a second restart while setup cells re-run queues them again in document order', async () => {
    start([cell(1, 'setup'), cell(2, 'setup')])
    engine.calls.slice().forEach((call) => finish(call))
    engine.emit('ready', INFO, { restarted: false })
    await settle()
    engine.emit('restarting')
    engine.emit('ready', INFO, { restarted: true })
    const firstRedo = engine.calls.slice(2)
    firstRedo[0].handlers.onStart()
    engine.emit('restarting')
    finish(firstRedo[0], RESTARTED)
    engine.emit('ready', INFO, { restarted: true })
    expect(firstRedo[1].stopped).toBe(true)
    const secondRedo = engine.calls.slice(4)
    expect(secondRedo.map((call) => call.code)).toEqual(['code_1', 'code_2'])
    secondRedo.forEach((call) => finish(call))
    await settle()
    expect(header()).toBe('Ready (version 3.14.2)')
  })

  it('a restart during startup does not report Ready for the old worker', async () => {
    start([cell(1, 'setup')])
    engine.emit('ready', INFO, { restarted: false })
    engine.emit('restarting')
    finish(engine.calls[0], { ok: false, error: null, stopped: true, restarted: true, elapsedMs: 0 })
    await settle()
    expect(header()).toBe('Restarting Python…')
  })

  it('resolves a relative indexURL against baseURI', () => {
    start(DOC, { indexURL: 'pyodide/debug/' })
    expect(engine.opts.indexURL).toBe('https://example.test/docs/pyodide/debug/')
  })

  it('treats a non-array packages value as empty', () => {
    start(DOC, { packages: {} })
    expect(engine.opts.packages).toEqual([])
  })

  it('a fatal event shows the reason in the header', () => {
    start(DOC, { showStartupMessage: false })
    expect(ctx.document.getElementById('qpyodide-status-message-text')).toBe(null)
    engine.emit('fatal', 'Failed to fetch')
    expect(header()).toBe("Couldn't start: Failed to fetch")
  })

  it('a restart shows in the history', () => {
    start([cell(1, 'setup')])
    engine.emit('ready', INFO, { restarted: false })
    engine.calls[0].handlers.onStart()
    engine.emit('restarting')
    expect(ctx.qpyodide.history.entries.map((entry) => Boolean(entry.restart))).toEqual([false, true])
  })

  it('a restarting event shows Restarting Python… in the header', () => {
    start(DOC)
    engine.emit('restarting')
    expect(header()).toBe('Restarting Python…')
  })

  it('the page panel follows Python through startup, setup cells, a restart and failure', async () => {
    start(DOC)
    const headline = () => ctx.document.querySelector('#qpyodide-page-status .qpyodide-page-headline').textContent
    expect(headline()).toBe('Loading Python…')
    engine.calls[0].handlers.onStart()
    expect(headline()).toMatch(/^Running setup cells \(1 of \d\)$/)
    engine.emit('ready', INFO, { restarted: false })
    for (const call of [...engine.calls]) finish(call)
    await settle()
    expect(headline()).toBe('Ready')
    engine.emit('restarting')
    expect(headline()).toBe('Restarting Python…')
    engine.emit('fatal', 'blocked')
    expect(headline()).toBe("Python couldn't start")
  })

  it('Run all runs the interactive cells and not setup or output cells', () => {
    const { cells } = start(DOC)
    // Until the autorun cell is done, Stop all is there instead.
    for (const call of [...engine.calls]) finish(call)
    const before = engine.calls.length
    ctx.document.getElementById('qpyodide-run-all').click()
    const ran = engine.calls.slice(before).map((call) => call.code)
    expect(ran.length).toBeGreaterThan(0)
    const interactive = cells.filter((c) => c.options.context === 'interactive').map((c) => c.code)
    expect(ran.every((code) => interactive.includes(code))).toBe(true)
  })

  it('the title line only shows by itself when there is no panel', () => {
    const line = () => ctx.document.getElementById('qpyodide-status-message-area')
    start(DOC, { showStartupMessage: undefined, panel: 'margin' })
    expect(line()).toBe(null)
    start(DOC, { showStartupMessage: undefined, panel: 'corner' })
    expect(line()).toBe(null)
    start(DOC, { showStartupMessage: undefined, panel: 'none' })
    expect(line()).not.toBe(null)
    start(DOC, { showStartupMessage: false, panel: 'none' })
    expect(line()).toBe(null)
    start(DOC, { showStartupMessage: true, panel: 'margin' })
    expect(line()).not.toBe(null)
  })

  it('waits to hear whether an isolating page reloads before it starts Python', async () => {
    const load = async (reloading) => {
      const startup = vi.fn()
      const qpyodide = { isolate: vi.fn(async () => reloading) }
      ctx = loadBrowserScripts(FILES, { globals: { qpyodide, qpyodideConfig: { isolationWorker: './w.js' } } })
      ctx.qpyodide.startup = startup
      await settle()
      expect(qpyodide.isolate).toHaveBeenCalledWith('./w.js')
      return startup.mock.calls.length
    }
    expect(await load(true)).toBe(0)
    expect(await load(false)).toBe(1)
  })
})
