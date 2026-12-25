import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

class FakeWorker {
  constructor(source) {
    this.source = source
    this.posted = []
    this.terminated = false
    this.onmessage = null
    this.onerror = null
  }

  postMessage(message) {
    this.posted.push(message)
  }

  terminate() {
    this.terminated = true
  }

  emit(message) {
    this.onmessage?.({ data: message })
  }

  fail(message) {
    this.onerror?.({ message, preventDefault() {} })
  }

  runs() {
    return this.posted.filter((message) => message.type === 'run')
  }
}

const READY = { type: 'ready', pyodideVersion: '314.0.8', pythonVersion: '3.14.2', failedPackages: [] }
const OPTIONS = { label: 'cell-1', warning: true, figWidth: null, figHeight: null, dpi: null }
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('PyodideEngine', () => {
  let ctx
  let workers
  let t

  const makeEngine = (overrides = {}) =>
    new ctx.qpyodide.PyodideEngine({
      indexURL: 'https://cdn.example/pyodide/v314.0.8/full/',
      homeDir: '/home/pyodide',
      packages: ['attrs'],
      workerSource: 'worker source',
      runtimeSource: 'runtime source',
      helpSource: 'help source',
      exercisesSource: 'exercises source',
      createWorker: (source) => {
        const worker = new FakeWorker(source)
        workers.push(worker)
        return worker
      },
      isolated: false,
      now: () => t,
      ...overrides,
    })

  const readyEngine = (overrides) => {
    const engine = makeEngine(overrides)
    engine.start()
    workers[0].emit(READY)
    return engine
  }

  beforeEach(() => {
    workers = []
    t = 0
    ctx = loadBrowserScripts(['qpyodide-engine.js'])
  })

  it('start posts init with indexURL, homeDir, packages, both Python sources and a null interruptBuffer when not isolated', () => {
    const engine = makeEngine()
    engine.start()
    expect(workers).toHaveLength(1)
    expect(workers[0].source).toBe('worker source')
    expect(workers[0].posted).toEqual([{
      type: 'init',
      indexURL: 'https://cdn.example/pyodide/v314.0.8/full/',
      homeDir: '/home/pyodide',
      packages: ['attrs'],
      runtimeSource: 'runtime source',
      helpSource: 'help source',
      exercisesSource: 'exercises source',
      interruptBuffer: null,
      mayStartAgain: true,
    }])
    expect(engine.state).toBe('starting')
    expect(engine.canInterrupt).toBe(false)
  })

  it('start passes a SharedArrayBuffer when isolated', () => {
    const engine = makeEngine({ isolated: true })
    engine.start()
    expect(workers[0].posted[0].interruptBuffer).toBeInstanceOf(ctx.SharedArrayBuffer)
    expect(engine.canInterrupt).toBe(true)
  })

  it('re-emits worker status messages', () => {
    const engine = makeEngine()
    const seen = []
    engine.on('status', (message) => seen.push(message))
    engine.start()
    workers[0].emit({ type: 'status', message: 'Starting Python…' })
    expect(seen).toEqual(['Starting Python…'])
  })

  it('put off until its first use, it starts once, ahead of the code that asked for it', () => {
    const engine = makeEngine()
    let starts = 0
    engine.startOnUse(() => {
      starts += 1
      engine.start()
      engine.run('setup', OPTIONS)
    })
    engine.restart()
    expect(workers, 'there is nothing to restart').toHaveLength(0)
    engine.run('first', OPTIONS)
    engine.run('second', OPTIONS)
    engine.use()
    expect(starts).toBe(1)
    workers[0].emit(READY)
    expect(workers[0].runs()[0].code).toBe('setup')
    expect(engine.queue.map(({ code }) => code)).toEqual(['first', 'second'])
  })

  it('ready sets state and info and calls ready handlers', () => {
    const engine = makeEngine()
    const seen = []
    engine.on('ready', (info, meta) => seen.push([info, meta]))
    engine.start()
    workers[0].emit(READY)
    expect(engine.state).toBe('ready')
    expect(engine.info).toEqual({ pyodideVersion: '314.0.8', pythonVersion: '3.14.2', failedPackages: [] })
    expect(seen).toEqual([[engine.info, { restarted: false }]])
  })

  it('a run requested before ready calls onQueued and is posted only after ready', () => {
    const engine = makeEngine()
    engine.start()
    const calls = []
    engine.run('1 + 1', OPTIONS, { onQueued: () => calls.push('queued'), onStart: () => calls.push('start') })
    expect(calls).toEqual(['queued'])
    expect(workers[0].runs()).toEqual([])
    workers[0].emit(READY)
    expect(calls).toEqual(['queued', 'start'])
    expect(workers[0].runs()).toHaveLength(1)
    expect(workers[0].runs()[0]).toMatchObject({ code: '1 + 1', label: 'cell-1', warning: true, figWidth: null, figHeight: null, dpi: null })
    expect(typeof workers[0].runs()[0].pixelRatio).toBe('number')
  })

  it('a run on an idle ready engine starts without onQueued', () => {
    const engine = readyEngine()
    const calls = []
    engine.run('x', OPTIONS, { onQueued: () => calls.push('queued'), onStart: () => calls.push('start') })
    expect(calls).toEqual(['start'])
  })

  it('tells queued runs how many are ahead of them, each time that changes', () => {
    const engine = readyEngine()
    const heard = []
    const run = (name, extra) => engine.run(name, OPTIONS, { onQueued: (ahead) => heard.push([name, ahead]) }, extra)
    run('a')
    const b = run('b')
    run('c')
    expect(heard).toEqual([['b', 1], ['c', 2]])
    heard.length = 0
    run('first', { front: true })
    expect(heard).toEqual([['first', 1], ['b', 2], ['c', 3]])
    heard.length = 0
    b.stop()
    expect(heard).toEqual([['c', 2]])
    heard.length = 0
    workers[0].emit({ type: 'done', runId: workers[0].runs()[0].runId, error: null })
    expect(heard).toEqual([['c', 1]])
  })

  it('runs one at a time in FIFO order', () => {
    const engine = readyEngine()
    const first = engine.run('a', OPTIONS)
    engine.run('b', OPTIONS)
    expect(workers[0].runs().map((r) => r.code)).toEqual(['a'])
    workers[0].emit({ type: 'done', runId: first.id, error: null })
    expect(workers[0].runs().map((r) => r.code)).toEqual(['a', 'b'])
  })

  it('front runs go ahead of queued runs but keep their own order', () => {
    const engine = makeEngine()
    engine.start()
    engine.run('normal-1', OPTIONS)
    engine.run('front-1', OPTIONS, {}, { front: true })
    engine.run('normal-2', OPTIONS)
    engine.run('front-2', OPTIONS, {}, { front: true })
    workers[0].emit(READY)
    for (let i = 0; i < 4; i++) {
      const runs = workers[0].runs()
      workers[0].emit({ type: 'done', runId: runs[runs.length - 1].runId, error: null })
    }
    expect(workers[0].runs().map((r) => r.code)).toEqual(['front-1', 'front-2', 'normal-1', 'normal-2'])
  })

  it('routes stream, display and packages events to the run with the matching runId', async () => {
    const engine = readyEngine()
    const events = []
    const handle = engine.run('x', OPTIONS, {
      onStream: (name, text) => events.push(['stream', name, text]),
      onDisplay: (data, metadata) => events.push(['display', data, metadata]),
      onPackages: (names) => events.push(['packages', names]),
    })
    const id = handle.id
    workers[0].emit({ type: 'packages', runId: id, names: ['numpy'] })
    workers[0].emit({ type: 'stream', runId: id, name: 'stdout', text: 'hi\n' })
    workers[0].emit({ type: 'stream', runId: id + 99, name: 'stdout', text: 'other\n' })
    workers[0].emit({ type: 'display', runId: id, data: { 'text/plain': '2' }, metadata: {} })
    workers[0].emit({ type: 'done', runId: id, error: null })
    expect(events).toEqual([
      ['packages', ['numpy']],
      ['stream', 'stdout', 'hi\n'],
      ['display', { 'text/plain': '2' }, {}],
    ])
    expect(await handle.done).toMatchObject({ ok: true, error: null, stopped: false, restarted: false })
  })

  it('starts a new worker when the download got stuck, without losing the queue', async () => {
    const engine = makeEngine()
    const seen = []
    for (const event of ['restarting', 'fatal']) engine.on(event, () => seen.push(event))
    engine.start()
    const handle = engine.run('1', OPTIONS)
    expect(workers[0].posted[0].mayStartAgain).toBe(true)
    workers[0].emit({ type: 'stuck' })
    workers[1].emit({ type: 'stuck' })
    expect(workers.map(({ terminated }) => terminated)).toEqual([true, true, false])
    expect(workers[2].posted[0].mayStartAgain, 'not forever').toBe(false)
    workers[2].emit(READY)
    expect(workers[2].runs()).toHaveLength(1)
    workers[2].emit({ type: 'done', runId: handle.id, error: null })
    expect(await handle.done).toMatchObject({ ok: true })
    expect(seen).toEqual([])
    engine.restart()
    expect(workers[3].posted[0].mayStartAgain).toBe(true)
  })

  it('tells a cell that its packages take long', () => {
    const engine = readyEngine()
    let slow = 0
    const handle = engine.run('import pandas', OPTIONS, { onSlow: () => { slow += 1 } })
    workers[0].emit({ type: 'slow', runId: handle.id })
    expect(slow).toBe(1)
  })

  it('sends the solution of an exercise and routes the verdict back', () => {
    const engine = readyEngine()
    const verdicts = []
    const handle = engine.run('x', { ...OPTIONS, exercise: true, solution: '2', checks: 'result == 2', mistakes: ['1'], setup: [['s', '0']], inherit: false, part: true }, { onVerdict: (verdict) => verdicts.push(verdict) })
    expect(workers[0].runs()[0]).toMatchObject({ exercise: true, solution: '2', checks: 'result == 2', mistakes: ['1'], setup: [['s', '0']], inherit: false, part: true })
    workers[0].emit({ type: 'verdict', runId: handle.id, correct: false, message: 'No.', mistake: 0 })
    expect(verdicts).toEqual([{ correct: false, message: 'No.', detail: undefined, mistake: 0 }])
  })

  it('routes loaded to the run with the matching runId', () => {
    const engine = readyEngine()
    const loaded = []
    const handle = engine.run('import numpy', OPTIONS, { onLoaded: () => loaded.push('loaded') })
    workers[0].emit({ type: 'loaded', runId: handle.id + 99 })
    workers[0].emit({ type: 'loaded', runId: handle.id })
    expect(loaded).toEqual(['loaded'])
  })

  it('a run that raises resolves ok false with the error', async () => {
    const engine = readyEngine()
    const handle = engine.run('1/0', OPTIONS)
    const error = { name: 'ZeroDivisionError', message: 'division by zero', traceback: 'tb', interrupted: false }
    workers[0].emit({ type: 'done', runId: handle.id, error })
    expect(await handle.done).toMatchObject({ ok: false, error, stopped: false, restarted: false })
  })

  it('stop on a queued run resolves {stopped: true, restarted: false} and never posts it', async () => {
    const engine = readyEngine()
    const first = engine.run('a', OPTIONS)
    const second = engine.run('b', OPTIONS)
    second.stop()
    expect(await second.done).toMatchObject({ ok: false, stopped: true, restarted: false })
    workers[0].emit({ type: 'done', runId: first.id, error: null })
    expect(workers[0].runs().map((r) => r.code)).toEqual(['a'])
    expect(workers).toHaveLength(1)
  })

  it('stop on a running run when isolated writes 2 into the interrupt buffer and resolves from the worker\'s done', async () => {
    const engine = readyEngine({ isolated: true })
    const sab = workers[0].posted[0].interruptBuffer
    const handle = engine.run('while True: pass', OPTIONS)
    handle.stop()
    expect(new Int32Array(sab)[0]).toBe(2)
    expect(workers[0].terminated).toBe(false)
    let settled = false
    handle.done.then(() => { settled = true })
    await flush()
    expect(settled).toBe(false)
    const error = { name: 'KeyboardInterrupt', message: 'Execution interrupted.', traceback: '', interrupted: true }
    workers[0].emit({ type: 'done', runId: handle.id, error })
    expect(await handle.done).toMatchObject({ ok: false, error, stopped: true, restarted: false })
  })

  it('stop on a running run when isolated also asks the worker to cancel it', () => {
    const engine = readyEngine({ isolated: true })
    const handle = engine.run('import matplotlib', OPTIONS)
    handle.stop()
    expect(workers[0].posted.filter((message) => message.type === 'cancel')).toEqual([{ type: 'cancel', runId: handle.id }])
  })

  it('tells the cell when it has to wait for the interrupt', () => {
    const engine = readyEngine({ isolated: true })
    const stopping = []
    const running = engine.run('import pandas', { ...OPTIONS }, { onStopping: () => stopping.push('running') })
    const queued = engine.run('1', { ...OPTIONS }, { onStopping: () => stopping.push('queued') })
    queued.stop()
    expect(stopping).toEqual([])
    running.stop()
    expect(stopping).toEqual(['running'])
  })

  it('a second stop while the interrupt is pending restarts the worker', async () => {
    const engine = readyEngine({ isolated: true })
    const handle = engine.run('stuck()', OPTIONS)
    handle.stop()
    handle.stop()
    expect(workers[0].terminated).toBe(true)
    expect(workers).toHaveLength(2)
    expect(await handle.done).toMatchObject({ stopped: true, restarted: true })
  })

  it('a restart counts runs from the start again', () => {
    const engine = readyEngine()
    expect(engine.runCount).toBe(0)
    engine.runCount = 5
    const seen = []
    engine.on('restarting', () => seen.push(engine.runCount))
    engine.restart()
    expect(seen).toEqual([0])
  })

  it('stop on a running run when not isolated terminates the worker, starts a new one and resolves {stopped: true, restarted: true}', async () => {
    const engine = readyEngine()
    const readies = []
    engine.on('ready', (info, meta) => readies.push(meta))
    const restarting = []
    engine.on('restarting', () => restarting.push(true))
    const running = engine.run('while True: pass', OPTIONS)
    engine.run('after', OPTIONS)
    running.stop()
    expect(await running.done).toMatchObject({ ok: false, error: null, stopped: true, restarted: true })
    expect(workers[0].terminated).toBe(true)
    expect(workers).toHaveLength(2)
    expect(restarting).toEqual([true])
    expect(engine.state).toBe('starting')
    expect(workers[1].runs()).toEqual([])
    workers[1].emit(READY)
    expect(readies).toEqual([{ restarted: true }])
    expect(workers[1].runs().map((r) => r.code)).toEqual(['after'])
  })

  it('ignores messages from a terminated worker', () => {
    const engine = readyEngine()
    const events = []
    const running = engine.run('x', OPTIONS)
    const next = engine.run('y', OPTIONS, { onStream: (name, text) => events.push(text) })
    running.stop()
    workers[1].emit(READY)
    workers[0].emit({ type: 'stream', runId: running.id, name: 'stdout', text: 'stale' })
    workers[0].emit({ type: 'stream', runId: next.id, name: 'stdout', text: 'stale too' })
    workers[0].emit({ type: 'done', runId: next.id, error: null })
    workers[0].emit({ type: 'fatal', message: 'old' })
    expect(events).toEqual([])
    expect(engine.state).toBe('ready')
  })

  it('ready handlers run before the queue resumes so they can put runs at the front', () => {
    const engine = readyEngine()
    const running = engine.run('x', OPTIONS)
    engine.run('queued', OPTIONS)
    engine.on('ready', (info, { restarted }) => {
      if (restarted) engine.run('setup', OPTIONS, {}, { front: true })
    })
    running.stop()
    workers[1].emit(READY)
    expect(workers[1].runs().map((r) => r.code)).toEqual(['setup'])
  })

  it('fatal resolves queued and later runs with a StartupError carrying the reason', async () => {
    const engine = makeEngine()
    const fatals = []
    engine.on('fatal', (reason) => fatals.push(reason))
    engine.start()
    const queued = engine.run('a', OPTIONS)
    workers[0].emit({ type: 'fatal', message: 'Failed to fetch' })
    const startupError = { name: 'StartupError', message: 'Failed to fetch', traceback: '', interrupted: false }
    expect(await queued.done).toMatchObject({ ok: false, error: startupError, stopped: false, restarted: false })
    expect(engine.state).toBe('failed')
    expect(fatals).toEqual(['Failed to fetch'])
    const doneCalls = []
    const later = engine.run('b', OPTIONS, { onDone: (result) => doneCalls.push(result) })
    expect(await later.done).toMatchObject({ ok: false, error: startupError })
    expect(doneCalls).toHaveLength(1)
    expect(workers[0].runs()).toEqual([])
  })

  it('a worker error event before ready is fatal', () => {
    const engine = makeEngine()
    const fatals = []
    engine.on('fatal', (reason) => fatals.push(reason))
    engine.start()
    workers[0].fail('boom')
    expect(engine.state).toBe('failed')
    expect(fatals).toEqual(['boom'])
  })

  it('createWorker throwing is fatal', async () => {
    const engine = makeEngine({ createWorker: () => { throw new Error('blocked by CSP') } })
    const fatals = []
    engine.on('fatal', (reason) => fatals.push(reason))
    engine.start()
    expect(engine.state).toBe('failed')
    expect(fatals).toEqual(['blocked by CSP'])
    const handle = engine.run('x', OPTIONS)
    expect((await handle.done).error.name).toBe('StartupError')
  })

  it('elapsedMs runs from onStart to done', async () => {
    const engine = readyEngine()
    t = 1000
    const handle = engine.run('x', OPTIONS)
    t = 3500
    workers[0].emit({ type: 'done', runId: handle.id, error: null })
    expect((await handle.done).elapsedMs).toBe(2500)
  })

  it('elapsedMs leaves out installing packages and waiting for input', async () => {
    const engine = readyEngine()
    let reply = null
    const handle = engine.run('x', { ...OPTIONS, input: true }, { onInput: (prompt, answer) => { reply = answer } })
    const { runId } = workers[0].runs()[0]
    t = 100
    workers[0].emit({ type: 'packages', runId, names: ['numpy'], wanted: ['numpy'] })
    t = 5100
    workers[0].emit({ type: 'loaded', runId })
    t = 5300
    workers[0].emit({ type: 'input', runId, prompt: '' })
    t = 9300
    reply('hi')
    t = 9400
    workers[0].emit({ type: 'done', runId, error: null })
    expect(await handle.done).toMatchObject({ elapsedMs: 400, installMs: 5000 })
  })

  it('a run stopped while installing counts only the install', async () => {
    const engine = readyEngine()
    const handle = engine.run('x', OPTIONS)
    const { runId } = workers[0].runs()[0]
    workers[0].emit({ type: 'packages', runId, names: ['numpy'], wanted: ['numpy'] })
    t = 3000
    handle.stop()
    expect(await handle.done).toMatchObject({ stopped: true, elapsedMs: 0, installMs: 3000 })
  })

  it('onDone receives the same result the done promise resolves to', async () => {
    const engine = readyEngine()
    const seen = []
    const handle = engine.run('x', OPTIONS, { onDone: (result) => seen.push(result) })
    workers[0].emit({ type: 'done', runId: handle.id, error: null })
    expect(seen).toEqual([await handle.done])
  })

  it('resets the interrupt buffer to 0 before each run', () => {
    const engine = readyEngine({ isolated: true })
    const view = new Int32Array(workers[0].posted[0].interruptBuffer)
    const first = engine.run('a', OPTIONS)
    first.stop()
    workers[0].emit({ type: 'done', runId: first.id, error: null })
    expect(view[0]).toBe(2)
    engine.run('b', OPTIONS)
    expect(view[0]).toBe(0)
  })

  it('restart() without an active run keeps queued runs for the new worker', () => {
    const engine = makeEngine()
    engine.start()
    engine.run('queued', OPTIONS)
    engine.restart()
    expect(workers[0].terminated).toBe(true)
    workers[1].emit(READY)
    expect(workers[1].runs().map((r) => r.code)).toEqual(['queued'])
  })

  it('createBlobWorker starts a named module worker from a blob URL', () => {
    const made = []
    const ctx2 = loadBrowserScripts(['qpyodide-engine.js'], {
      globals: {
        Worker: class { constructor(url, options) { made.push([url, options]) } },
      },
    })
    ctx2.URL.createObjectURL = (blob) => `blob:${blob.type}`
    ctx2.qpyodide.createBlobWorker('source')
    expect(made).toEqual([['blob:text/javascript', { type: 'module', name: 'quarto-pyodide' }]])
  })

  it('createBlobWorker makes one blob URL per source, however often Python restarts', () => {
    const made = []
    const ctx2 = loadBrowserScripts(['qpyodide-engine.js'], {
      globals: {
        Worker: class { constructor(url) { made.push(url) } },
      },
    })
    let count = 0
    ctx2.URL.createObjectURL = () => `blob:${++count}`
    ctx2.qpyodide.createBlobWorker('source')
    ctx2.qpyodide.createBlobWorker('source')
    ctx2.qpyodide.createBlobWorker('other')
    expect(made).toEqual(['blob:1', 'blob:1', 'blob:2'])
  })

  // Chrome refuses a module worker from a blob URL on a page opened from disk.
  it('createBlobWorker carries the source in the URL on pages opened from disk', () => {
    const made = []
    const ctx2 = loadBrowserScripts(['qpyodide-engine.js'], {
      url: 'file:///Users/reader/Downloads/page.html',
      globals: {
        Worker: class { constructor(url, options) { made.push([url, options]) } },
      },
    })
    ctx2.qpyodide.createBlobWorker("postMessage('100% \u2713') // #1")
    const [[url, options]] = made
    expect(options).toEqual({ type: 'module', name: 'quarto-pyodide' })
    const [type, source] = url.split(',')
    expect(type).toBe('data:text/javascript;charset=utf-8')
    expect(url).not.toContain('#')
    expect(decodeURIComponent(source)).toBe("postMessage('100% \u2713') // #1")
  })

  it('routes an input request to its run and posts the reply while it is active', () => {
    const engine = readyEngine()
    const asked = []
    const handle = engine.run('input()', { ...OPTIONS, input: true }, { onInput: (prompt, reply) => asked.push([prompt, reply]) })
    expect(workers[0].runs()[0].input).toBe(true)
    workers[0].emit({ type: 'input', runId: handle.id, prompt: 'Name? ' })
    expect(asked[0][0]).toBe('Name? ')
    asked[0][1]('Ada')
    expect(workers[0].posted.at(-1)).toEqual({ type: 'input', runId: handle.id, text: 'Ada' })
    workers[0].emit({ type: 'done', runId: handle.id, error: null })
    const count = workers[0].posted.length
    asked[0][1]('late')
    expect(workers[0].posted).toHaveLength(count)
  })

  it('asks for the variables between two runs, and passes the answer on', () => {
    const engine = makeEngine()
    const lists = []
    engine.on('variables', (list) => lists.push(list))
    engine.on('ran', () => engine.requestVariables())
    engine.start()
    engine.requestVariables()
    expect(workers[0].posted.map(({ type }) => type), 'Python has none yet').toEqual(['init'])
    workers[0].emit(READY)
    const first = engine.run('x = 1', OPTIONS)
    engine.run('y = 2', OPTIONS)
    workers[0].emit({ type: 'done', runId: first.id, error: null })
    // Ahead of the next run, which could take long.
    expect(workers[0].posted.map(({ type }) => type)).toEqual(['init', 'run', 'variables', 'run'])
    const variables = [{ name: 'x', type: 'int', value: '1' }]
    workers[0].emit({ type: 'variables', variables })
    expect(lists).toEqual([variables])
  })

  it('asks once for all the lists on the page that want to follow a run', () => {
    const engine = makeEngine()
    engine.start()
    workers[0].emit(READY)
    for (let i = 0; i < 2; i += 1) engine.on('ran', () => engine.requestVariables())
    const asked = () => workers[0].posted.filter(({ type }) => type === 'variables').length
    const run = engine.run('x = 1', OPTIONS)
    workers[0].emit({ type: 'done', runId: run.id, error: null })
    expect(asked()).toBe(1)
    return Promise.resolve().then(() => {
      engine.requestVariables()
      expect(asked(), 'one that opens later').toBe(2)
    })
  })

  it('asks what is in a variable in the same way', () => {
    const engine = makeEngine()
    const answers = []
    engine.on('part', (answer) => answers.push(answer))
    engine.start()
    engine.requestPart({ envir: 'ex01', name: 'df', path: [0], start: 100 })
    expect(workers[0].posted).toHaveLength(1)
    workers[0].emit(READY)
    const sort = { column: 1, name: 't', down: true }
    engine.requestPart({ view: 2, envir: 'ex01', name: 'df', path: [0], start: 100, sort })
    expect(workers[0].posted[1]).toEqual({ type: 'part', view: 2, envir: 'ex01', name: 'df', path: [0], start: 100, sort })
    const answer = { type: 'part', view: 2, envir: 'ex01', name: 'df', path: [0], part: null }
    workers[0].emit(answer)
    expect(answers).toEqual([answer])
  })

  it('gets a table as text, or some rows and columns of it', async () => {
    const engine = makeEngine()
    engine.start()
    workers[0].emit(READY)
    const opened = { envir: 'ex01', name: 'df', path: [0], start: 100, sort: { column: 1, name: 't', down: true } }
    const [one, other] = [{ rows: [], columns: [] }, { rows: [4, 2], columns: [1] }].map((copied) => engine.copyTable({ ...opened, copied }))
    const [first, second] = workers[0].posted.slice(-2)
    expect(second).toEqual({ type: 'copy', id: second.id, envir: 'ex01', name: 'df', path: [0], sort: opened.sort, rows: [4, 2], columns: [1] })
    workers[0].emit({ type: 'copy', id: second.id, text: 'b' })
    workers[0].emit({ type: 'copy', id: first.id, text: 'a' })
    expect(await Promise.all([one, other])).toEqual(['a', 'b'])
    const failed = engine.copyTable({ ...opened, copied: { rows: [], columns: [] } })
    workers[0].emit({ type: 'copy', id: workers[0].posted.at(-1).id, text: null })
    await expect(failed).rejects.toThrow("couldn't copy")
    const lost = engine.copyTable({ ...opened, copied: { rows: [], columns: [] } })
    engine.restart()
    await expect(lost, 'nobody waits for a worker that is gone').rejects.toThrow('restarted')
  })
})
