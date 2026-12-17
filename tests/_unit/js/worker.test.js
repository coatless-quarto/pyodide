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

  it('posts nothing until 50 ms pass', () => {
    buf.write('stdout', 'a')
    expect(posts).toEqual([])
  })

  it('merges consecutive writes into one message', () => {
    buf.write('stdout', 'a')
    buf.write('stdout', 'b')
    buf.flush()
    expect(posts).toEqual([{ type: 'stream', runId: 7, name: 'stdout', text: 'ab' }])
  })

  it('flushes when the stream name changes', () => {
    buf.write('stdout', 'a')
    buf.write('stderr', 'b')
    buf.flush()
    expect(posts.map((p) => p.name)).toEqual(['stdout', 'stderr'])
    expect(posts.map((p) => p.text)).toEqual(['a', 'b'])
  })

  it('flushes once 50 ms have passed', () => {
    buf.write('stdout', 'a')
    t += 50
    buf.write('stdout', 'b')
    expect(posts).toHaveLength(1)
    expect(posts[0].text).toBe('ab')
  })

  it('flushes at 65536 characters', () => {
    buf.write('stdout', 'x'.repeat(65536))
    expect(posts).toHaveLength(1)
  })

  it('flush with nothing buffered posts nothing', () => {
    buf.flush()
    expect(posts).toEqual([])
  })

  // Pyodide 0.26+ turns a JS null into `jsnull`, not None, and matplotlib
  // then rejects it as a figure size. undefined becomes None.
  it('passes unset figure options to Python as undefined', () => {
    const kwargs = ctx.qpyodideWorker.runKwargs({
      label: 'cell-1', warning: true, figWidth: null, figHeight: 4, dpi: null, pixelRatio: 2,
    })
    expect(Object.keys(kwargs)).toEqual(['label', 'warning', 'fig_width', 'fig_height', 'dpi', 'pixel_ratio'])
    expect(kwargs.fig_width).toBeUndefined()
    expect(kwargs.dpi).toBeUndefined()
    expect(kwargs.fig_height).toBe(4)
    expect(kwargs.pixel_ratio).toBe(2)
  })
})
