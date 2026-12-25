import { describe, it, expect } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const { arrangePlots } = loadBrowserScripts(['qpyodide-slide-layout.js']).qpyodide

/** How plots of 700 by 500 pixels go on a slide, with the width and height there is for them. */
const arrange = (groups, below, beside, more = 0) => {
  const room = ([width, height], groups) => ({ width, height, groups, more })
  const plots = groups.reduce((sum, count) => sum + count)
  const { scale, columns, beside: isBeside } = arrangePlots({ width: 700, height: 500, below: room(below, groups), beside: beside && room(beside, [plots]) })
  return [isBeside ? 'beside' : 'below', Math.round(700 * scale), columns]
}

describe('plots on a slide', () => {
  it('are never larger than on a page', () => {
    expect(arrange([1], [2000, 2000], [2000, 2000])).toEqual(['below', 700, 1])
  })

  it('go next to the code only if that makes them clearly larger', () => {
    expect(arrange([1], [900, 250], [500, 550])).toEqual(['beside', 500, 1])
    expect(arrange([1], [900, 350], [500, 550])).toEqual(['below', 490, 1])
  })

  it('share rows, unless there is something between them', () => {
    expect(arrange([2], [912, 400])).toEqual(['below', 450, 2])
    expect(arrange([1, 1], [912, 700])).toEqual(['below', 490, 1])
    expect(arrange([4], [900, 100], [612, 600])).toEqual(['beside', 300, 2])
  })

  it('leave room for the caption of each row', () => {
    expect(arrange([1, 1], [912, 740], null, 20)).toEqual(['below', 490, 1])
  })

  it('stay large enough to read, but no wider than their room', () => {
    expect(arrange([3], [900, 60])).toEqual(['below', 240, 3])
    expect(arrange([8], [900, 60])).toEqual(['below', 240, 3])
    expect(arrange([1], [900, 20], [200, 550])).toEqual(['beside', 200, 1])
  })

  it('have the room they need in a cell that fills the window', () => {
    const ctx = loadBrowserScripts(['qpyodide-plots.js', 'qpyodide-slide-layout.js'], { bodyHtml: '<div class="reveal"><div class="slides"><section><div id="cell" class="qpyodide-expanded qpyodide-beside qpyodide-output-scrolls"><div id="output"></div><div class="qpyodide-output-plots"></div></div></section></div></div>' })
    const element = ctx.document.getElementById('cell')
    ctx.qpyodide.fitCell({ element, output: ctx.document.getElementById('output'), groupPlots() {} })
    expect(element.className).toBe('qpyodide-expanded')
    expect(element.querySelector('.qpyodide-output-plots')).toBe(null)
  })
})
