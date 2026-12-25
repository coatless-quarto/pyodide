import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

describe('several plots in a row', () => {
  let ctx
  let output
  let fitted
  const figure = (name) => {
    const node = ctx.document.createElement('figure')
    node.className = 'qpyodide-figure'
    node.innerHTML = `<img src="data:image/png;base64,${name}"><button></button>`
    return node
  }
  const text = () => ctx.document.createElement('pre')
  const name = (img) => img.getAttribute('src').split(',')[1]
  /** What readers see, with those that share a block in brackets */
  const shown = () => [...output.children].map((node) => {
    if (!node.matches('.qpyodide-plots')) return node.querySelector('img') ? name(node.querySelector('img')) : 'text'
    return [...node.querySelectorAll('.qpyodide-figure:not(.qpyodide-plot-other) > img')].map(name)
  })
  const buttons = () => [...output.querySelectorAll('.qpyodide-plot-strip button')]
  const group = (least) => ctx.qpyodide.groupPlots(output, { least, onChoose: () => fitted.push(shown()) })

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-output.js', 'qpyodide-plots.js'], { bodyHtml: '<div class="qpyodide-output"></div>' })
    output = ctx.document.querySelector('.qpyodide-output')
    fitted = []
  })

  it('shows one at a time from three plots on, and small ones to choose from', () => {
    output.append(figure('a'), figure('b'), text(), figure('c'), figure('d'), figure('e'))
    group()
    expect(shown()).toEqual(['a', 'b', 'text', ['c']])
    expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual(['Show plot 1 of 3', 'Show plot 2 of 3', 'Show plot 3 of 3'])
    expect(buttons().map((button) => name(button.querySelector('img')))).toEqual(['c', 'd', 'e'])
    buttons()[1].click()
    expect(shown()).toEqual(['a', 'b', 'text', ['d']])
    expect(buttons().map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    expect(fitted, 'which may need other room').toHaveLength(1)
  })

  it('goes through them with the arrow keys, and not on to the next slide', () => {
    output.append(figure('a'), figure('b'), figure('c'))
    group()
    const slides = vi.fn()
    ctx.document.addEventListener('keydown', slides)
    const press = (key, more) => ctx.document.activeElement.dispatchEvent(new ctx.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
    buttons()[0].focus()
    press('ArrowRight')
    expect([shown(), ctx.document.activeElement]).toEqual([[['b']], buttons()[1]])
    press('ArrowRight')
    press('ArrowRight')
    expect([shown(), ctx.document.activeElement], 'the last one').toEqual([[['c']], buttons()[2]])
    press('ArrowLeft')
    expect(shown()).toEqual([['b']])
    expect(slides).not.toHaveBeenCalled()
    press('ArrowLeft', { altKey: true })
    expect(slides, 'the browser has its own keys').toHaveBeenCalledTimes(1)
  })

  it('takes in those that come later, and keeps the one that shows', () => {
    output.append(figure('a'), figure('b'), figure('c'))
    group()
    buttons()[2].click()
    output.append(figure('d'))
    group()
    expect(shown()).toEqual([['c']])
    expect(buttons()).toHaveLength(4)
    expect(buttons()[2].getAttribute('aria-pressed')).toBe('true')
    output.append(text(), figure('e'))
    group()
    expect(shown()).toEqual([['c'], 'text', 'e'])
  })

  it('has room for more during a run, and shows both if there are only two in the end', () => {
    output.append(figure('a'), figure('b'))
    group(2)
    expect(shown()).toEqual([['a']])
    group()
    expect(shown()).toEqual(['a', 'b'])
    expect(output.querySelector('.qpyodide-plot-other, .qpyodide-plot-strip')).toBe(null)
  })
})
