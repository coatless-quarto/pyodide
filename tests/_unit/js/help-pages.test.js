import { describe, it, expect, vi, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const parameters = (count) => ({
  list: Array.from({ length: count }, (_, i) => ({ name: `x${i}`, type: i ? '' : 'int, optional', parts: [{ text: `Thing \`${i}\`.` }] })),
})
const help = (count = 2) => ({
  title: 'mean',
  source: 'function in numpy',
  sections: [
    { name: 'Description', parts: [{ text: 'Averages <b>`a`</b>, or `b`.' }] },
    { name: 'Usage', parts: [{ code: 'mean(a)\nmean(b)' }] },
    { name: 'Parameters', parts: [parameters(count)] },
    { name: 'Returns', parts: [{ items: ['A number', 'or `None`'] }] },
  ],
})
const MIME = 'application/vnd.qpyodide.help+json'

describe('help pages', () => {
  let ctx
  const all = (root, selector) => [...root.querySelectorAll(selector)]
  const names = (root, selector) => all(root, selector).map((node) => node.textContent)
  const press = (node, key) => node.dispatchEvent(new ctx.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const draw = (options, count) => {
    const node = ctx.qpyodide.helpPage(help(count), options)
    ctx.document.body.append(node)
    return node
  }

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-dialog.js', 'qpyodide-help-pages.js', 'qpyodide-output.js'])
    ctx.matchMedia = () => ({ matches: false })
  })

  describe('on a page', () => {
    it('show how to use a function first, and fold the rest', () => {
      const node = draw({ open: true })
      expect(names(node, 'h5')).toEqual(['Description', 'Usage', 'Parameters'])
      expect(names(node, 'summary')).toEqual(['Returns'])
      expect(node.querySelector('p').innerHTML).toBe('Averages &lt;b&gt;<code>a</code>&lt;/b&gt;, or <code>b</code>.')
      expect(names(node, 'pre')).toEqual(['mean(a)\nmean(b)'])
      expect(names(node, 'dt')).toEqual(['x0', 'x1'])
      expect(names(node, 'dd')).toEqual(['int, optionalThing 0.', 'Thing 1.'])
      expect(names(node, 'li')).toEqual(['A number', 'or None'])
    })

    it('fold a long list of parameters too, sooner on a phone', () => {
      expect(names(draw({ open: true }, 7), 'summary')).toEqual(['Parameters', 'Returns'])
      ctx.matchMedia = () => ({ matches: true })
      expect(names(draw({ open: true }), 'summary')).toEqual(['Parameters', 'Returns'])
    })

    it('are one line next to other results, which unfolds in place', () => {
      const node = draw({ open: false })
      const button = node.querySelector('button')
      const body = node.querySelector('.qpyodide-doc')
      expect(button.textContent.replace(/\s+/g, ' ').trim()).toBe('mean function in numpy Show help')
      expect([body.hidden, button.getAttribute('aria-expanded')]).toEqual([true, 'false'])
      button.click()
      expect([body.hidden, button.getAttribute('aria-expanded'), button.getAttribute('aria-controls')]).toEqual([false, 'true', body.id])
      expect(button.title).toBe('Close the help')
      expect(button.querySelector('.qpyodide-doc-toggle').textContent, 'only a cross').toBe('')
    })
  })

  describe('on a slide', () => {
    const selected = (node) => names(node, '[role=tab][aria-selected=true]')

    it('have a tab for each section', () => {
      const node = draw({ open: true, slide: true })
      expect(names(node, '[role=tab]')).toEqual(['Overview', 'Parameters', 'Returns'])
      const panel = node.querySelector('[role=tabpanel]')
      expect(names(panel, 'h5')).toEqual(['Description', 'Usage'])
      node.querySelectorAll('[role=tab]')[2].click()
      expect(selected(node)).toEqual(['Returns'])
      expect(names(panel, 'li')).toEqual(['A number', 'or None'])
      expect(panel.getAttribute('aria-labelledby')).toBe(node.querySelectorAll('[role=tab]')[2].id)
    })

    it('keep the keys pressed in them from the slides', () => {
      const node = draw({ open: true, slide: true })
      const slides = vi.fn()
      ctx.document.addEventListener('keydown', slides)
      const tabs = node.querySelectorAll('[role=tab]')
      tabs[0].focus()
      press(tabs[0], 'ArrowLeft')
      expect([selected(node), ctx.document.activeElement]).toEqual([['Returns'], tabs[2]])
      press(tabs[2], 'ArrowRight')
      expect(selected(node)).toEqual(['Overview'])
      press(tabs[0], 'End')
      expect(selected(node)).toEqual(['Returns'])
      press(node.querySelector('[role=tabpanel]'), 'ArrowDown')
      press(node.querySelector('.qpyodide-doc-row'), ' ')
      expect(slides).not.toHaveBeenCalled()
      press(node.querySelector('.qpyodide-doc-row'), 'ArrowRight')
      expect(slides, 'the line is a button, and slides go on from there').toHaveBeenCalledOnce()
    })

    it('open in a window next to other results, and only that closes at Escape', () => {
      const button = draw({ slide: true, window: true }).querySelector('button')
      const slides = vi.fn()
      ctx.document.addEventListener('keydown', slides)
      const window = () => ctx.document.getElementById('qpyodide-help-window')
      expect([button.getAttribute('aria-haspopup'), window()]).toEqual(['dialog', null])
      for (const close of [() => press(ctx.document.activeElement, 'Escape'), () => window().querySelector('[aria-label="Close"]').click()]) {
        button.click()
        expect(window().querySelector('h2').textContent).toBe('mean function in numpy')
        expect(ctx.document.activeElement === window().querySelector('[role=tab]')).toBe(true)
        close()
        expect([window() === null, ctx.document.activeElement === button]).toEqual([true, true])
      }
      expect(slides).not.toHaveBeenCalled()
    })
  })

  describe('in the output', () => {
    let output
    let renderer
    let frames
    const later = async () => { frames.splice(0).forEach((frame) => frame()) }
    const shown = () => [...output.children].map((node) => {
      const row = node.querySelector('.qpyodide-doc-row')
      return row ? `help ${row.getAttribute('aria-haspopup') ?? (row.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed')}` : node.textContent
    })
    const start = (options = {}, holder = '<div id="out"></div>') => {
      ctx.document.body.innerHTML = holder
      output = ctx.document.getElementById('out')
      frames = []
      renderer = new ctx.qpyodide.OutputRenderer(output, options, { schedule: (frame) => frames.push(frame) })
    }
    const show = (title = 'mean') => renderer.display({ [MIME]: JSON.stringify({ ...help(), title }) })
    const SLIDE = '<div class="reveal"><div class="slides"><section><div id="out"></div></section></div></div>'

    it('open if there is nothing else, once the run is over', () => {
      start()
      show()
      expect(shown(), 'nobody knows yet if there will be more').toEqual([])
      renderer.finish()
      expect(shown()).toEqual(['help open'])
      renderer.clear()
      show()
      renderer.finish()
      expect(shown()).toEqual(['help open'])
    })

    it('are one line in their place among other results', () => {
      start()
      renderer.stream('stdout', 'a')
      show()
      renderer.stream('stdout', 'b')
      later()
      show()
      renderer.display({ 'image/png': 'AAAA' })
      renderer.finish()
      expect(shown()).toEqual(['a', 'help closed', 'b', 'help closed', ''])

      start()
      show()
      show('median')
      renderer.finish()
      expect(shown()).toEqual(['help closed', 'help closed'])

      start()
      show()
      renderer.error(new Error('Oh no'))
      renderer.finish()
      expect(shown()).toEqual(['help closed', 'Oh no'])
    })

    it('do not wait for a long run to end', () => {
      vi.useFakeTimers()
      ctx.setTimeout = (...args) => setTimeout(...args)
      start()
      const drawn = vi.fn()
      renderer.onLate = drawn
      show()
      vi.advanceTimersByTime(1000)
      expect(shown()).toEqual(['help closed'])
      expect(drawn).toHaveBeenCalledOnce()
      renderer.finish()
      expect(shown()).toEqual(['help open'])
      vi.useRealTimers()
    })

    it('use a window on slides, unless there is nothing else', () => {
      start({}, SLIDE)
      show()
      renderer.finish()
      expect(shown()).toEqual(['help open'])
      expect(output.querySelector('[role=tablist]')).not.toBe(null)
      show()
      renderer.finish()
      expect(shown()).toEqual(['help open', 'help dialog'])

      start({}, SLIDE.replace('class="reveal"', 'class="reveal reveal-scroll"'))
      show()
      renderer.finish()
      expect(shown(), 'phones').toEqual(['help dialog'])
    })

    it('stay out of cells that hide their results', () => {
      start({ results: 'hide' })
      show()
      renderer.finish()
      expect(shown()).toEqual([])
    })
  })
})
