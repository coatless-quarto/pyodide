import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { loadWorkerScript } from '../../_harness/load-globals.js'

describe('worker source', () => {
  let ctx
  let posts
  let t
  let buf

  beforeEach(() => {
    posts = []
    t = 0
    ctx = loadWorkerScript('qpyodide-worker.js', {
      postMessage: (message) => posts.push(message),
      performance: { now: () => t },
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (...args) => clearTimeout(...args),
      AbortController,
      URL,
      Response,
    })
    buf = new ctx.qpyodideWorker.StreamBuffer((message) => posts.push(message), () => t)
    buf.runId = 7
  })

  it('registers onmessage synchronously', () => {
    expect(typeof ctx.onmessage).toBe('function')
  })

  // Synchronous Python code never yields to the worker's event loop, so no
  // timer can flush between a print and the end of a long computation.
  it('posts a write at once when nothing was posted in the last 50 ms', () => {
    buf.write('stdout', 'start\n')
    expect(posts).toEqual([{ type: 'stream', runId: 7, name: 'stdout', text: 'start\n' }])
  })

  it('posts a print that follows a long synchronous stretch at once', () => {
    buf.write('stdout', 'step 0\n')
    t += 1500
    buf.write('stdout', 'step 1\n')
    expect(posts.map((p) => p.text)).toEqual(['step 0\n', 'step 1\n'])
  })

  it('holds writes for 50 ms after a post and merges them', () => {
    buf.write('stdout', 'a')
    t += 10
    buf.write('stdout', 'b')
    buf.write('stdout', 'c')
    expect(posts.map((p) => p.text)).toEqual(['a'])
    buf.flush()
    expect(posts).toEqual([
      { type: 'stream', runId: 7, name: 'stdout', text: 'a' },
      { type: 'stream', runId: 7, name: 'stdout', text: 'bc' },
    ])
  })

  it('flushes when the stream name changes', () => {
    buf.write('stdout', 'a')
    t += 10
    buf.write('stdout', 'b')
    buf.write('stderr', 'c')
    buf.flush()
    expect(posts.map((p) => p.name)).toEqual(['stdout', 'stdout', 'stderr'])
    expect(posts.map((p) => p.text)).toEqual(['a', 'b', 'c'])
  })

  it('flushes once 50 ms have passed since the last post', () => {
    buf.write('stdout', 'a')
    t += 10
    buf.write('stdout', 'b')
    t += 40
    buf.write('stdout', 'c')
    expect(posts.map((p) => p.text)).toEqual(['a', 'bc'])
  })

  it('flushes at 65536 characters', () => {
    buf.write('stdout', 'a')
    buf.write('stdout', 'x'.repeat(65536))
    expect(posts).toHaveLength(2)
  })

  it('flush with nothing buffered posts nothing', () => {
    buf.flush()
    expect(posts).toEqual([])
  })

  it('knows the files of older releases, which name one of them differently', () => {
    const { coreFiles } = ctx.qpyodideWorker
    expect(coreFiles('https://cdn.example/full/', '314.0.8')).toEqual(
      ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'pyodide-lock.json', 'python_stdlib.zip'].map((file) => `https://cdn.example/full/${file}`),
    )
    expect(coreFiles('https://cdn.example/full/', '0.27.2')).toContain('https://cdn.example/full/pyodide.asm.js')
    expect(coreFiles('https://cdn.example/full/', '0.27.2')).toHaveLength(5)
  })

  describe('helper packages', () => {
    const offering = (...known) => {
      const loaded = []
      return { loaded, loadPackage: async (names) => {
        const missing = [names].flat().find((name) => !known.includes(name))
        if (missing) throw new Error(`No known package with name '${missing}'`)
        loaded.push(...[names].flat())
      } }
    }

    it('come with Pyodide', async () => {
      const pyodide = offering('micropip', 'pyodide-http')
      await ctx.qpyodideWorker.loadHelpers(pyodide)
      expect(pyodide.loaded).toEqual(['micropip', 'pyodide-http'])
    })

    it('may lack the one for web requests in a copy that somebody hosts', async () => {
      const pyodide = offering('micropip')
      await ctx.qpyodideWorker.loadHelpers(pyodide)
      expect(pyodide.loaded).toEqual(['micropip'])
    })

    it('have to include micropip', async () => {
      await expect(ctx.qpyodideWorker.loadHelpers(offering('pyodide-http'))).rejects.toThrow("'micropip'")
    })
  })

  describe('slow downloads', () => {
    const BASE = 'https://cdn.example/full/'
    let requests
    let slow
    let rescuer

    beforeEach(() => {
      vi.useFakeTimers()
      requests = []
      slow = 0
      const fetch = (url, options = {}) => new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        requests.push({ url, options, resolve, reject })
      })
      rescuer = ctx.qpyodideWorker.createRescuer({ fetch, onSlow: () => { slow += 1 } })
    })

    afterEach(() => vi.useRealTimers())

    const wheel = `${BASE}six.whl`
    const later = (ms) => vi.advanceTimersByTimeAsync(ms)
    const outcome = (promise) => {
      const seen = { how: 'waiting' }
      promise.then((value) => Object.assign(seen, { how: 'done', value }), (error) => Object.assign(seen, { how: 'failed', error }))
      return seen
    }

    it('a download that arrives in time is left alone', async () => {
      const seen = outcome(rescuer.fetchFrom(BASE)(wheel, { integrity: 'sha256-x' }))
      await later(9000)
      requests[0].resolve(new Response('six', { status: 404, headers: { 'x-kept': 'yes' } }))
      await later(60000)
      expect([seen.value.status, seen.value.headers.get('x-kept'), await seen.value.text()]).toEqual([404, 'yes', 'six'])
      expect([requests.length, requests[0].options, slow]).toEqual([1, { integrity: 'sha256-x' }, 0])
    })

    // Another plain request would share the slow connection, and make it slower.
    const ANOTHER_CONNECTION = { mode: 'no-cors', credentials: 'include', cache: 'reload' }

    it('a stuck one is fetched over another connection, and then read and checked as usual', async () => {
      const seen = outcome(rescuer.fetchFrom(BASE)(new URL(wheel), { integrity: 'sha256-x' }))
      await later(10000)
      expect(requests.map(({ url }) => String(url))).toEqual([wheel, wheel])
      expect(requests[1].options).toEqual({ ...ANOTHER_CONNECTION, signal: expect.any(AbortSignal) })
      requests[1].resolve(new Response())
      await later(0)
      expect(requests[2]).toMatchObject({ url: new URL(wheel), options: { integrity: 'sha256-x' } })
      expect(requests[2].options.mode).toBeUndefined()
      requests[2].resolve(new Response('six'))
      await later(0)
      expect(seen.how).toBe('done')
      expect(await seen.value.text()).toBe('six')
      expect(requests[1].options.signal.aborted, 'left open, the file is lost from the cache with the worker').toBe(true)
      await later(60000)
      expect([requests.length, slow]).toEqual([3, 1])
    })

    it('one that stops halfway is stuck too', async () => {
      const seen = outcome(rescuer.fetchFrom(BASE)(wheel))
      requests[0].resolve(new Response(new ReadableStream({ start: (body) => body.enqueue(new Uint8Array(1)) })))
      await later(9000)
      expect(seen.how).toBe('waiting')
      await later(1000)
      requests[1].resolve(new Response())
      await later(0)
      requests[2].resolve(new Response('six'))
      await later(0)
      expect(await seen.value?.text()).toBe('six')
    })

    it('a slow connection is not kept busy with copies', async () => {
      const seen = outcome(rescuer.fetchFrom(BASE)(wheel))
      await later(14000)
      expect(requests[1].options.signal.aborted, 'the copy gives up after 4 seconds').toBe(true)
      await later(19000)
      expect(requests).toHaveLength(2)
      await later(1000)
      expect(requests).toHaveLength(3)
      await later(7000)
      expect(requests[2].options.signal.aborted, 'each copy gets twice as long').toBe(false)
      await later(1000)
      expect(requests[2].options.signal.aborted).toBe(true)
      requests[0].resolve(new Response('six'))
      await later(0)
      expect(await seen.value.text()).toBe('six')
      await later(200000)
      expect(requests).toHaveLength(3)
    })

    it('a failed download gets a second chance, and then fails as before', async () => {
      const lucky = outcome(rescuer.fetchFrom(BASE)(wheel))
      requests[0].reject(new Error('connection reset'))
      await later(0)
      requests[1].resolve(new Response())
      await later(0)
      requests[2].resolve(new Response('six'))
      await later(0)
      expect(lucky.how).toBe('done')
      const unlucky = outcome(rescuer.fetchFrom(BASE)(wheel))
      const error = new Error('offline')
      requests[3].reject(error)
      await later(0)
      requests[4].resolve(new Response())
      await later(0)
      requests[5].resolve(new Response('', { status: 404 }))
      await later(0)
      expect([unlucky.how, unlucky.error, slow]).toEqual(['failed', error, 0])
    })

    // One of the networks behind jsDelivr can be stuck for a while, however often it is asked.
    describe('from jsDelivr', () => {
      const JSDELIVR = 'https://cdn.jsdelivr.net/pyodide/v1/full/'
      const OTHER = 'https://fastly.jsdelivr.net/pyodide/v1/full/'

      it('a stuck one is fetched from its other server', async () => {
        const seen = outcome(rescuer.fetchFrom(JSDELIVR)(`${JSDELIVR}six.whl`, { integrity: 'sha256-x' }))
        await later(10000)
        expect(requests.map(({ url }) => url)).toEqual([`${JSDELIVR}six.whl`, `${OTHER}six.whl`])
        expect(requests[1].options).toEqual({ integrity: 'sha256-x', signal: expect.any(AbortSignal) })
        requests[1].resolve(new Response('six'))
        await later(60000)
        expect(await seen.value?.text()).toBe('six')
        expect([requests.length, slow]).toEqual([2, 1])
      })

      it('the other way round works too, and one that is out of reach is skipped', async () => {
        const seen = outcome(rescuer.fetchFrom(OTHER)(`${OTHER}six.whl`))
        await later(10000)
        expect(requests[1].url).toBe(`${JSDELIVR}six.whl`)
        requests[1].reject(new Error('blocked'))
        await later(0)
        expect(requests[2]).toMatchObject({ url: `${OTHER}six.whl`, options: ANOTHER_CONNECTION })
        requests[2].resolve(new Response())
        await later(0)
        requests[3].resolve(new Response('six'))
        await later(0)
        expect(await seen.value?.text()).toBe('six')
      })

      it('one that keeps readers waiting too leaves time for a new connection', async () => {
        const seen = outcome(rescuer.fetchFrom(JSDELIVR)(`${JSDELIVR}six.whl`))
        await later(13000)
        expect(requests).toHaveLength(2)
        await later(1000)
        expect(requests.map(({ url }) => url)).toEqual([`${JSDELIVR}six.whl`, `${OTHER}six.whl`, `${JSDELIVR}six.whl`])
        expect(requests[1].options.signal.aborted).toBe(true)
        await later(4000)
        expect(requests[2].options.signal.aborted, 'each gets 4 seconds').toBe(true)
        await later(19000)
        expect([requests.length, seen.how]).toEqual([3, 'waiting'])
      })

      it('the files that follow come from the server that was better', async () => {
        const fetch = rescuer.fetchFrom(JSDELIVR)
        outcome(fetch(`${JSDELIVR}six.whl`))
        await later(10000)
        requests[1].resolve(new Response('six'))
        await later(0)
        const next = outcome(fetch(`${JSDELIVR}numpy.whl`, { integrity: 'sha256-y' }))
        expect(requests[2]).toEqual(expect.objectContaining({ url: `${OTHER}numpy.whl`, options: { integrity: 'sha256-y' } }))
        await later(10000)
        expect(requests[3].url, 'and the other way round').toBe(`${JSDELIVR}numpy.whl`)
        requests[3].resolve(new Response('numpy'))
        await later(0)
        expect(await next.value?.text()).toBe('numpy')
      })

      it('Python starts again from the server that has what is missing', async () => {
        let moved = 0
        const files = () => ['a.mjs', 'b.wasm', 'there.json'].map((file) => JSDELIVR + file)
        const seen = outcome(rescuer.load(new Promise(() => {}), files, (url) => url.endsWith('there.json'), () => { moved += 1 }))
        await later(10000)
        expect(requests.map(({ url }) => url)).toEqual([`${OTHER}a.mjs`, `${OTHER}b.wasm`])
        requests[0].resolve(new Response('a'))
        await later(0)
        expect([seen.how, moved]).toEqual(['waiting', 0])
        requests[1].resolve(new Response('b'))
        await later(0)
        expect([seen.how, seen.value, moved]).toEqual(['done', null, 1])
      })

      it('Python stays with the server if the other one is no better', async () => {
        let moved = 0
        const seen = outcome(rescuer.load(new Promise(() => {}), () => [`${JSDELIVR}a.mjs`], () => false, () => { moved += 1 }))
        await later(10000)
        requests[0].reject(new Error('blocked'))
        await later(0)
        expect(requests[1]).toMatchObject({ url: `${JSDELIVR}a.mjs`, options: ANOTHER_CONNECTION })
        requests[1].resolve(new Response())
        await later(0)
        requests[2].resolve(new Response('a'))
        await later(0)
        expect([seen.how, seen.value, moved]).toEqual(['done', null, 0])
      })
    })

    // Some of them must not be sent twice.
    it('requests by the reader\'s own code are none of its business', async () => {
      const fetch = rescuer.fetchFrom(BASE)
      fetch('https://api.example/orders', { method: 'POST' })
      fetch(new Request('https://api.example/orders'))
      await later(60000)
      expect(requests).toHaveLength(2)
    })

    it('Python itself starts again once fresh copies of the files that are missing are there', async () => {
      // The browser lists the copies too, even one that was given up.
      const listed = (url) => url === 'there.json' || requests.some((request) => request.url === url)
      const seen = outcome(rescuer.load(new Promise(() => {}), () => ['a.mjs', 'b.wasm', 'there.json'], listed))
      await later(10000)
      expect(requests.map(({ url }) => url)).toEqual(['a.mjs', 'b.wasm'])
      requests[0].resolve(new Response())
      await later(0)
      requests[2].resolve(new Response('a'))
      await later(4000)
      expect(seen.how, 'one of them is still missing').toBe('waiting')
      await later(20000)
      expect(requests.map(({ url }) => url)).toEqual(['a.mjs', 'b.wasm', 'a.mjs', 'b.wasm'])
      requests[3].resolve(new Response())
      await later(0)
      requests[4].resolve(new Response('b'))
      await later(0)
      expect(seen).toEqual({ how: 'done', value: null })
    })

    it('a slow computer is no reason to start again', async () => {
      const seen = outcome(rescuer.load(new Promise((resolve) => setTimeout(resolve, 50000, 'pyodide')), () => ['a.mjs'], () => true))
      await later(50000)
      expect([seen.value, requests.length, slow]).toEqual(['pyodide', 0, 0])
    })

    // Browsers also list files that broke off, and pages with an error in their place.
    describe('a start that fails although every file is listed', () => {
      const CDN = 'https://cdn.example/full/'
      const error = new Error('Program terminated with exit(1)')
      const load = () => outcome(rescuer.load(Promise.reject(error), () => [`${CDN}a.mjs`, `${CDN}b.wasm`], () => true))
      const all = () => new Response('all of it')

      it('reads the files again, from the cache if they are there, and starts again', async () => {
        const seen = load()
        await later(0)
        expect(requests.map(({ url, options }) => [url, options.mode, options.cache])).toEqual([[`${CDN}a.mjs`, undefined, undefined], [`${CDN}b.wasm`, undefined, undefined]])
        requests.forEach((request) => request.resolve(all()))
        await later(0)
        expect([seen.how, seen.value, requests.length, slow]).toEqual(['done', null, 2, 0])
      })

      it('gets a file that breaks off again over another connection', async () => {
        const seen = load()
        await later(0)
        requests[0].resolve(all())
        requests[1].resolve(new Response(new ReadableStream({ start: (body) => body.error(new Error('broke off')) })))
        await later(0)
        expect(requests[2]).toMatchObject({ url: `${CDN}b.wasm`, options: ANOTHER_CONNECTION })
        requests[2].resolve(new Response())
        await later(0)
        requests[3].resolve(all())
        await later(0)
        expect([seen.how, seen.value]).toEqual(['done', null])
      })

      it('names the file that never arrives', async () => {
        const seen = load()
        await later(0)
        requests[0].resolve(all())
        requests[1].resolve(new Response('busy', { status: 503 }))
        await later(0)
        requests[2].reject(new Error('offline'))
        await later(0)
        expect([seen.how, seen.error.message, seen.error.cause]).toEqual(['failed', "Couldn't download b.wasm from cdn.example.", error])
      })
    })
  })

  // It only logs the error, and its promise never settles.
  it('Python fails to start when Pyodide cannot read its WebAssembly', async () => {
    const error = new TypeError('Response has unsupported status code')
    const original = async () => { throw error }
    const wasm = { instantiateStreaming: original }
    const { noticeBrokenWasm } = ctx.qpyodideWorker
    const start = () => new Promise(() => { wasm.instantiateStreaming('response', 'imports').catch(() => {}) })
    await expect(noticeBrokenWasm(start, wasm)).rejects.toBe(error)
    expect(wasm.instantiateStreaming).toBe(original)
    wasm.instantiateStreaming = async (...given) => given
    expect(await noticeBrokenWasm(() => wasm.instantiateStreaming('response', 'imports'), wasm)).toEqual(['response', 'imports'])
  })

  // Pyodide reads the flag and then lowers it. A Stop between the two got lost.
  it('a Stop that comes while Pyodide looks at the flag stays for the next look', () => {
    const view = new Int32Array(new SharedArrayBuffer(4))
    const flag = ctx.qpyodideWorker.interruptFlag(view)
    const look = (meanwhile = () => {}) => {
      const seen = flag[0]
      meanwhile()
      flag[0] = 0
      return seen
    }
    expect(look()).toBe(0)
    expect(look(() => Atomics.store(view, 0, 2))).toBe(0)
    expect(look()).toBe(2)
    expect(look()).toBe(0)
  })

  describe('runner', () => {
    const INTERRUPTED = { name: 'KeyboardInterrupt', message: 'Execution interrupted.', traceback: '', interrupted: true }
    let releasePackages
    let packageOptions
    let finishCode
    let ran
    let runner
    let cleared
    let interrupts
    let shielded
    let failure

    beforeEach(() => {
      ran = []
      cleared = 0
      interrupts = []
      shielded = false
      failure = null
      const uninterrupted = async (work) => {
        shielded = true
        try {
          return await work()
        } finally {
          shielded = false
        }
      }
      const pyodide = {
        loadPackagesFromImports: (code, options) => {
          packageOptions = options
          return new Promise((resolve) => { releasePackages = resolve })
        },
      }
      const runtime = {
        run: {
          callKwargs: (code) => {
            ran.push(code)
            if (failure) throw failure
            return new Promise((resolve) => { finishCode = resolve })
          },
        },
        interrupt: () => interrupts.push(cleared),
      }
      runner = ctx.qpyodideWorker.createRunner({ pyodide, runtime, post: (message) => posts.push(message), buffer: buf, clearInterrupt: () => { cleared += 1 }, uninterrupted })
    })

    const dones = () => posts.filter((message) => message.type === 'done')
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0))

    // Pyodide's package loader catches the KeyboardInterrupt the interrupt
    // flag raises and carries on, so the flag alone cannot stop this phase.
    it('cancelling while packages load reports the run interrupted at once and skips its code', async () => {
      const finished = runner.run({ runId: 3, code: 'import matplotlib' })
      runner.cancel(3)
      expect(dones()).toEqual([{ type: 'done', runId: 3, error: INTERRUPTED }])
      releasePackages()
      await finished
      expect(ran).toEqual([])
      expect(dones()).toHaveLength(1)
    })

    it('loads the packages that a setup, a solution or a check imports too', async () => {
      const loaded = []
      const pyodide = { loadPackagesFromImports: async (code) => { loaded.push(code) } }
      const kwargs = []
      const runtime = { run: { callKwargs: async (code, options) => { kwargs.push([options.solution, options.checks]) } } }
      runner = ctx.qpyodideWorker.createRunner({ pyodide, runtime, post: (message) => posts.push(message), buffer: buf })
      await runner.run({ runId: 3, code: 'total', solution: 'import numpy', mistakes: ['import pandas'], setup: [['ex01-setup', 'import polars']] })
      await runner.run({ runId: 5, code: 'total', checks: 'import scipy' })
      await runner.run({ runId: 4, code: 'total', solution: null })
      expect(loaded).toEqual(['import polars', 'total', 'import numpy', 'import pandas', 'total', 'import scipy', 'total'])
      expect(kwargs).toEqual([['import numpy', undefined], [undefined, 'import scipy'], [undefined, undefined]])
    })

    // Interrupted, it leaves packages on disk that are only half there and
    // never get installed again.
    it('Stop never reaches the package loader, but does reach the code', async () => {
      const finished = runner.run({ runId: 3, code: 'import pandas' })
      expect(shielded).toBe(true)
      runner.cancel(3)
      expect(cleared, 'nothing is left to interrupt what runs next').toBe(1)
      releasePackages()
      await finished
      runner.run({ runId: 4, code: 'x = 1' })
      releasePackages()
      await turn()
      expect([ran, shielded]).toEqual([['x = 1'], false])
    })

    it('an interrupt outside the reader\'s code still counts as one', async () => {
      failure = Object.assign(new Error('Traceback … KeyboardInterrupt'), { type: 'KeyboardInterrupt' })
      const finished = runner.run({ runId: 3, code: 'x = 1' })
      releasePackages()
      await finished
      expect(dones()).toEqual([{ type: 'done', runId: 3, error: INTERRUPTED }])
    })

    // The interrupted loader prints a traceback after the run is over.
    it('text left over from a cancelled run never reaches the next run', async () => {
      const cancelled = runner.run({ runId: 3, code: 'import sympy' })
      runner.cancel(3)
      buf.write('stderr', 'Traceback')
      buf.write('stderr', ' KeyboardInterrupt')
      releasePackages()
      await cancelled
      const next = runner.run({ runId: 4, code: 'x + 1' })
      releasePackages()
      await turn()
      finishCode(undefined)
      await next
      const streams = posts.filter((message) => message.type === 'stream')
      expect(streams.map((message) => message.runId)).toEqual([3, 3])
    })

    // The worker only reads messages while Python is paused, as in time.sleep()
    // or await. The flag would then go off outside the cell, so it goes first.
    it('cancel while the code is paused clears the interrupt flag and interrupts the cell', async () => {
      const finished = runner.run({ runId: 3, code: 'x = 1' })
      releasePackages()
      await turn()
      expect(ran).toEqual(['x = 1'])
      runner.cancel(3)
      expect(interrupts, 'called once, after the flag was cleared').toEqual([1])
      expect(dones()).toEqual([])
      finishCode(undefined)
      await finished
      expect(dones()).toEqual([{ type: 'done', runId: 3, error: null }])
    })

    it('posts packages as they start loading and loaded once they have', async () => {
      const finished = runner.run({ runId: 3, code: 'import numpy' })
      packageOptions.messageCallback('Loading numpy, openblas')
      expect(posts).toEqual([{ type: 'packages', runId: 3, names: ['numpy', 'openblas'], wanted: [] }])
      releasePackages()
      await turn()
      expect(posts.at(-1)).toEqual({ type: 'loaded', runId: 3 })
      finishCode(undefined)
      await finished
    })

    it('says which packages the cell imports itself, going by import name', () => {
      const packages = {
        'scikit-learn': { name: 'scikit-learn', imports: ['sklearn'] },
        matplotlib: { name: 'matplotlib', imports: ['pylab', 'matplotlib'] },
        numpy: { name: 'numpy', imports: ['numpy'] },
      }
      let destroyed = 0
      const found = { toJs: () => ['sklearn.svm', 'matplotlib', 'os'], destroy: () => { destroyed += 1 } }
      const pyodide = { lockfile: { packages }, pyodide_py: { code: { find_imports: () => found } } }
      const names = ['matplotlib', 'numpy', 'scikit-learn']
      const { wantedPackages } = ctx.qpyodideWorker
      expect(wantedPackages(pyodide, 'code', names)).toEqual(['matplotlib', 'scikit-learn'])
      expect(destroyed).toBe(1)
      // Before Pyodide 0.28 the lock file is only on the private API.
      expect(wantedPackages({ ...pyodide, lockfile: undefined, _api: { lockfile_packages: packages } }, 'code', names)).toEqual(['matplotlib', 'scikit-learn'])
      expect(wantedPackages({}, 'code', names)).toEqual([])
    })

    it('posts no loaded message when the cell imports nothing new', async () => {
      const finished = runner.run({ runId: 3, code: 'x = 1' })
      releasePackages()
      await turn()
      finishCode(undefined)
      await finished
      expect(posts.map((message) => message.type)).toEqual(['done'])
    })

    it('asks the page for input and hands back the answer to that run only', async () => {
      const finished = runner.run({ runId: 3, code: 'input()' })
      releasePackages()
      await turn()
      buf.write('stdout', 'a')
      buf.write('stdout', 'b')
      const answer = runner.ask('Name? ')
      expect(posts.slice(-2)).toEqual([
        { type: 'stream', runId: 3, name: 'stdout', text: 'b' },
        { type: 'input', runId: 3, prompt: 'Name? ' },
      ])
      runner.answer(2, 'wrong run')
      runner.answer(3, 'Ada')
      expect(await answer).toBe('Ada')
      finishCode(undefined)
      await finished
    })

    // Python is paused, so the interrupt flag alone goes unseen; left set, it
    // would fire a second time while the first interrupt is being handled.
    it('cancel while waiting for input clears the interrupt flag and answers with nothing', async () => {
      const finished = runner.run({ runId: 3, code: 'input()' })
      releasePackages()
      await turn()
      const answer = runner.ask('')
      runner.cancel(3)
      expect(await answer).toBe(undefined)
      expect(cleared).toBe(1)
      expect(dones()).toEqual([])
      finishCode(undefined)
      await finished
    })

    it('a cancel that arrives after the code ended interrupts nothing', async () => {
      const finished = runner.run({ runId: 3, code: 'x = 1' })
      releasePackages()
      await turn()
      finishCode(undefined)
      await finished
      runner.cancel(3)
      expect(interrupts).toEqual([])
      expect(dones()).toHaveLength(1)
    })

    it('cancel for a different run is ignored', async () => {
      const finished = runner.run({ runId: 3, code: 'x = 1' })
      runner.cancel(2)
      releasePackages()
      await turn()
      finishCode(undefined)
      await finished
      expect(dones()).toEqual([{ type: 'done', runId: 3, error: null }])
    })
  })

  // Pyodide 0.26+ turns a JS null into `jsnull`, not None, and matplotlib
  // then rejects it as a figure size. undefined becomes None.
  it('passes unset figure options to Python as undefined', () => {
    const kwargs = ctx.qpyodideWorker.runKwargs({
      label: 'cell-1', warning: true, figWidth: null, figHeight: 4, dpi: null, pixelRatio: 2,
    })
    expect(Object.keys(kwargs)).toEqual(['label', 'warning', 'fig_width', 'fig_height', 'dpi', 'pixel_ratio', 'allow_input', 'envir', 'exercise', 'solution', 'checks', 'mistakes', 'setup', 'inherit', 'part'])
    expect(kwargs.envir).toBeUndefined()
    expect([kwargs.exercise, kwargs.solution, kwargs.inherit, kwargs.part]).toEqual([false, undefined, true, false])
    expect(kwargs.fig_width).toBeUndefined()
    expect(kwargs.dpi).toBeUndefined()
    expect(kwargs.fig_height).toBe(4)
    expect(kwargs.pixel_ratio).toBe(2)
  })
})
