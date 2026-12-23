import { describe, it, expect, beforeEach } from 'vitest'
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

    it('loads the packages that a solution or a check imports too', async () => {
      const loaded = []
      const pyodide = { loadPackagesFromImports: async (code) => { loaded.push(code) } }
      const kwargs = []
      const runtime = { run: { callKwargs: async (code, options) => { kwargs.push([options.solution, options.checks]) } } }
      runner = ctx.qpyodideWorker.createRunner({ pyodide, runtime, post: (message) => posts.push(message), buffer: buf })
      await runner.run({ runId: 3, code: 'total', solution: 'import numpy', mistakes: ['import pandas'] })
      await runner.run({ runId: 5, code: 'total', checks: 'import scipy' })
      await runner.run({ runId: 4, code: 'total', solution: null })
      expect(loaded).toEqual(['total', 'import numpy', 'import pandas', 'total', 'import scipy', 'total'])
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
    expect(Object.keys(kwargs)).toEqual(['label', 'warning', 'fig_width', 'fig_height', 'dpi', 'pixel_ratio', 'allow_input', 'envir', 'exercise', 'solution', 'checks', 'mistakes'])
    expect(kwargs.envir).toBeUndefined()
    expect([kwargs.exercise, kwargs.solution]).toEqual([false, undefined])
    expect(kwargs.fig_width).toBeUndefined()
    expect(kwargs.dpi).toBeUndefined()
    expect(kwargs.fig_height).toBe(4)
    expect(kwargs.pixel_ratio).toBe(2)
  })
})
