import { describe, it, expect, beforeAll } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import * as cheerio from 'cheerio'
import { renderFixture, renderFixtureWithLog, renderEpubText, normalizeVersion } from '../_harness/render.js'

/** The JSON the filter writes on the `globalThis.qpyodideConfig = …;` line. */
function config(html) {
  const match = html.match(/globalThis\.qpyodideConfig = (.*);\s*$/m)
  expect(match, 'page should carry qpyodideConfig').not.toBeNull()
  return JSON.parse(match[1])
}

const source = (file) => readFileSync(`_extensions/pyodide/${file}`, 'utf8')

describe('basic cell', () => {
  let html
  let $

  beforeAll(() => {
    html = renderFixture('basic-cell')
    $ = cheerio.load(html)
  })

  it('basic: one insertion point, one noscript, one cell', () => {
    expect($('#qpyodide-insertion-location-1')).toHaveLength(1)
    expect($('noscript')).toHaveLength(1)
    expect(config(html).cells).toEqual([{
      id: 1,
      code: '1 + 1',
      options: expect.objectContaining({ label: 'unnamed-chunk-1', autorun: 'false', context: 'interactive' }),
    }])
  })

  // Feed readers and searches never run the page's scripts.
  it('basic: the code is part of the page', () => {
    expect($('#qpyodide-insertion-location-1 pre').text()).toBe('1 + 1')
    expect($('noscript').text()).toMatch(/JavaScript/)
  })

  it('basic: default document settings', () => {
    expect(normalizeVersion(config(html).indexURL)).toBe('https://cdn.jsdelivr.net/pyodide/vX.Y.Z/full/')
    expect(config(html).indexURL).toBe('https://cdn.jsdelivr.net/pyodide/v314.0.8/full/')
    expect(config(html)).toMatchObject({
      homeDir: '/home/pyodide',
      packages: [],
      showHeaderMessage: false,
      showLanguageLogo: 'auto',
      loadOnDemand: 'auto',
      panel: 'margin',
    })
    // Left to the page, which knows whether it shows the panel.
    expect(config(html)).not.toHaveProperty('showStartupMessage')
    expect(html).toContain('classList.remove("fullcontent")')
  })

  it('every option value is a string', () => {
    for (const value of Object.values(config(html).cells[0].options)) {
      expect(typeof value).toBe('string')
    }
  })

  // Each source travels as one JSON string: templates that indent included
  // lines (revealjs does) cannot change a single line's contents.
  it('inlines the worker and runtime sources verbatim', () => {
    expect($('script#qpyodide-worker-source').attr('type')).toBe('application/json')
    expect(JSON.parse($('script#qpyodide-worker-source').text())).toBe(source('qpyodide-worker.js'))
    expect($('script#qpyodide-python-runtime').attr('type')).toBe('application/json')
    expect(JSON.parse($('script#qpyodide-python-runtime').text())).toBe(source('qpyodide_runtime.py'))
  })

  it('loads Monaco 0.58.0 and preconnects to the CDN', () => {
    const preconnect = $('link[rel="preconnect"]')
    expect(preconnect.attr('href')).toBe('https://cdn.jsdelivr.net')
    expect(preconnect.attr('crossorigin')).not.toBeUndefined()
    expect(html).toContain('https://cdn.jsdelivr.net/npm/monaco-editor@0.58.0/min/vs')
    expect(html).not.toContain('monaco-editor@0.4')
  })

  it('waits for nothing from another server before showing the page', () => {
    expect($('link[rel="stylesheet"][href^="http"]').map((_, el) => $(el).attr('href')).get()).toEqual([])
    expect($('script[src^="http"]').map((_, el) => $(el).attr('src')).get()).toEqual([])
  })

  it('includes each page file as a module script, startup last', () => {
    const modules = $('script[type="module"]').map((_, el) => $(el).text()).get()
    const position = (file) => modules.findIndex((text) => text.includes(source(file).trim()))
    const files = [
      'qpyodide-engine.js',
      'qpyodide-output.js',
      'qpyodide-editor.js',
      'qpyodide-theme.js',
      'qpyodide-status.js',
      'qpyodide-dialog.js',
      'qpyodide-history.js',
      'qpyodide-cells.js',
      'qpyodide-startup.js',
    ]
    const positions = files.map(position)
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    expect(positions.at(-1)).toBe(modules.length - 1)
    expect(position('qpyodide-startup.js')).toBeGreaterThan(modules.findIndex((t) => t.includes('qpyodideConfig')))
  })

  it('includes the styling', () => {
    expect($('style').text()).toContain('.qpyodide-editor-toolbar')
  })

  it('no longer ships the old page files', () => {
    expect(html).not.toContain('qpyodideCellDetails')
    expect(html).not.toContain('qpyodideInstallPythonPackagesList')
  })
})

describe('multiple cells', () => {
  it('numbers multiple cells consecutively', () => {
    const html = renderFixture('multiple-cells')
    const $ = cheerio.load(html)
    expect([1, 2, 3].map((id) => $(`#qpyodide-insertion-location-${id}`).length)).toEqual([1, 1, 1])
    expect($('noscript'), 'said once').toHaveLength(1)
    expect(config(html).cells.map((c) => [c.id, c.code, c.options.label])).toEqual([
      [1, 'a = 1', 'unnamed-chunk-1'],
      [2, 'b = 2', 'unnamed-chunk-2'],
      [3, 'a + b', 'unnamed-chunk-3'],
    ])
    expect($('script#qpyodide-worker-source')).toHaveLength(1)
  })
})

describe('cell options', () => {
  it('carries cell options and drops #| lines', () => {
    const [cell] = config(renderFixture('cell-options')).cells
    expect(cell.code).toBe('x = 1\nprint(x)')
    expect(cell.options).toMatchObject({
      context: 'output',
      autorun: 'true',
      label: 'my-label',
      'fig-width': '6',
      results: 'asis',
      classes: 'big wide',
      'read-only': 'true',
      'editor-code-line-numbers': '1-2',
      'fig-cap': 'A caption, quoted',
      'fig-alt': 'Bars rising from left to right',
      warning: 'false',
    })
  })
})

describe('environments', () => {
  it('a cell that starts clean gets one of its own, and none starts clean in the shared one', () => {
    const { html, log } = renderFixtureWithLog('e2e-environments')
    expect(config(html).cells.slice(-2).map(({ options }) => [options.label, options.envir])).toEqual([['clean', 'clean'], ['contradiction', 'global']])
    expect(log).toContain("The cell `contradiction` can't have both `inherit: false` and `envir: global`.")
  })
})

describe('exercises', () => {
  let html
  let log
  let $

  beforeAll(() => {
    ({ html, log } = renderFixtureWithLog('e2e-exercise'))
    $ = cheerio.load(html)
  })

  it('exercise: hints and solutions are no cells of their own', () => {
    expect(config(html).cells.map(({ id, options }) => [id, options.label, options.envir]))
      .toEqual([[1, 'ex01', 'ex01'], [2, 'shared', 'global'], [3, 'other-hint', ''], [4, 'ex02', 'ex02'], [5, 'ex03', 'ex03'], [6, 'ex04', 'ex04'], [7, 'ex05', 'ex05'], [8, 'ex06', 'ex06'], [9, 'ex07', 'ex07'], [10, 'plot', ''], [11, 'plot-check', ''], [12, 'ex08', 'ex08']])
  })

  it('exercise: help makes one of the cell it is named after, unless the cell says no', () => {
    expect(config(html).cells.map(({ options }) => [options.label, options.exercise]))
      .toEqual([['ex01', 'true'], ['shared', 'true'], ['other-hint', 'false'], ['ex02', 'true'], ['ex03', 'true'], ['ex04', 'true'], ['ex05', 'true'], ['ex06', 'true'], ['ex07', 'true'], ['plot', 'false'], ['plot-check', 'false'], ['ex08', 'true']])
  })

  it('exercise: a check gets the code of the solution', () => {
    expect(config(html).cells.map(({ solution }) => solution)).toEqual([
      'total = sum([1, 2, 3])\ntotal', undefined, undefined, 'def one():\n    return 1\n\none()', undefined, undefined, 'prices.append(6)\ntotal()', undefined, undefined, undefined, undefined, 'sum([1, 2, 3])',
    ])
  })

  it("exercise: the author's own check goes with the cell, not on the page", () => {
    expect(config(html).cells.map(({ checks }) => checks).filter(Boolean)).toEqual(['assert double(2) == 4, "Try `double(2)`."'])
    expect($('main').text()).not.toContain('assert')
  })

  it('exercise: says so when there is nothing to build on', () => {
    expect(log).toContain('The exercise `ex07` builds on `nowhere`, but no cell has that label.')
  })

  it('exercise: what prepares one goes with the cell, not on the page', () => {
    const setup = { label: 'ex05-setup', code: 'prices = [3]\nprint("hidden")\n\ndef total():\n    return sum(prices)' }
    expect(config(html).cells.map((cell) => cell.setup).filter(Boolean)).toEqual([
      [setup],
      [setup, { label: 'ex05-solution', code: 'prices.append(6)\ntotal()' }],
    ])
    expect($('main').text()).not.toContain('hidden')
  })

  it('exercise: common mistakes go with the cell, in order, with Markdown in their messages', () => {
    expect(config(html).cells.map(({ mistakes }) => mistakes).filter(Boolean)).toEqual([[
      { code: '0', message: 'That is <strong>nothing</strong>: start with <code>[1, 2, 3]</code>.' },
      { code: 'len([1, 2, 3])', message: 'That is how many numbers there are, not their “sum”.' },
    ]])
    expect($('main').text()).not.toContain('That is')
  })

  it('exercise: what to say about a correct answer goes with the cell, in Markdown', () => {
    expect(config(html).cells.map(({ options, message }) => [options.label, message]).filter(([, message]) => message)).toEqual([
      ['ex04', 'Twice as much.'], ['ex08', 'All <strong>three</strong> make <code>6</code>.'],
    ])
  })

  it('exercise: a solution that readers are not to see stays off the page', () => {
    expect($('[data-exercise="ex08"]')).toHaveLength(0)
    expect($('main').text()).not.toMatch(/sum\(\[1, 2, 3\]\)[^]*sum\(\[1, 2, 3\]\)|All three/)
  })

  it('exercise: only pages with exercises carry what they need', () => {
    const plain = cheerio.load(renderFixture('basic-cell'))
    for (const file of ['qpyodide-exercises.js', 'qpyodide-exercises.css']) {
      const carries = (page) => page('head').html().includes(source(file).trim().slice(0, 200))
      expect([file, carries($), carries(plain)]).toEqual([file, true, false])
    }
    const python = (page) => JSON.parse(page('#qpyodide-python-exercises').text() || '""')
    expect([python($), python(plain)]).toEqual([source('qpyodide_exercises.py'), ''])
  })

  it('sliders: they go with their cell, and the author hears about those that can\'t work', () => {
    const { html, log } = renderFixtureWithLog('e2e-sliders')
    const [dots, slow, , odd] = config(html).cells
    expect(dots.sliders).toEqual([{ name: 'n', min: 1, max: 20 }, { name: 'gap', min: 0, max: 1, step: 0.25 }])
    expect(dots.options).not.toHaveProperty('n')
    expect(dots.code).toBe('n = 3\ngap = 0.5\nprint("." * n, gap)')
    expect(slow.sliders).toHaveLength(1)
    expect(odd.sliders).toEqual([{ name: 'size', min: 1, max: 9 }])
    expect(log).toContain('The slider `bins` of the cell `odd` needs its lowest and highest number, such as `bins: [5, 50]`.')
    expect(log).toContain('The slider `size` of the cell `odd` needs `size = ` and a number in the code.')
    expect(log).not.toContain('`dots`')
    for (const file of ['qpyodide-sliders.js', 'qpyodide-sliders.css']) {
      const start = source(file).trim().slice(0, 60)
      expect([file, html.includes(start), renderFixture('basic-cell').includes(start)]).toEqual([file, true, false])
    }
  })

  it('icons: every page has their shapes', () => {
    expect(renderFixture('basic-cell')).toContain('.qpyodide-icon[data-icon="play"]')
  })

  it('slides: only they carry what fits plots on them', () => {
    const carries = (page) => ['qpyodide.arrangePlots = ', '.qpyodide-beside > *'].map((part) => page.includes(part))
    expect(carries(renderFixture('e2e-revealjs', 'revealjs'))).toEqual([true, true])
    expect(carries(renderFixture('basic-cell'))).toEqual([false, false])
  })

  it('exercise: they wait in the page, closed, for the exercise', () => {
    const sources = $('details.qpyodide-help-source')
    expect(sources.toArray().map((source) => {
      const { exercise, kind, number } = $(source).data()
      return [exercise, kind, String(number), $(source).find('summary').text(), $(source).attr('open')]
    })).toEqual([
      ['ex01', 'hint', '2', 'Hint', undefined],
      ['ex01', 'hint', '1', 'Hint', undefined],
      ['ex01', 'solution', '', 'Solution', undefined],
      ['ex02', 'solution', '', 'Solution', undefined],
      ['ex03', 'solution', '', 'Solution', undefined],
      ['ex04', 'solution', '', 'Solution', undefined],
      ['ex05', 'solution', '', 'Solution', undefined],
    ])
    expect(sources.eq(0).find('code.sourceCode.python').text().trim()).toBe('total = sum(...)')
    expect(sources.eq(1).find('strong').text()).toBe('function')
    expect(sources.text()).not.toContain('#|')
  })

  it('exercise: names that belong to no exercise stay as they are', () => {
    expect($('#other-solution').text().trim()).toBe('Just a div.')
    expect($('#other-solution').closest('details')).toHaveLength(0)
  })
})

describe('document options', () => {
  it('applies document options', () => {
    const html = renderFixture('meta-options')
    expect(config(html)).toMatchObject({
      indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.29.5/full/',
      packages: ['pandas', 'scikit-learn'],
      homeDir: '/home/user',
      showStartupMessage: true,
      showHeaderMessage: true,
      showLanguageLogo: 'true',
      loadOnDemand: 'false',
      panel: 'corner',
    })
    // The corner needs no room in the margin.
    expect(html).not.toContain('classList.remove("fullcontent")')
  })

  it('warns about an unknown choice for the logo and goes on with auto', () => {
    const { html, log } = renderFixtureWithLog('meta-panel')
    expect(log).toMatch(/show-language-logo: sometimes.*auto.*true.*false/)
    expect(config(html).showLanguageLogo).toBe('auto')
  })

  it('warns about an unknown panel placement and uses the margin', () => {
    const { html, log } = renderFixtureWithLog('meta-panel')
    expect(log).toMatch(/panel.*sideways.*margin.*corner.*none/)
    expect(config(html).panel).toBe('margin')
  })

  it('marks the page for isolation and puts the service worker beside it', () => {
    const worker = 'tests/_fixtures/qpyodide-isolation-worker.js'
    rmSync(worker, { force: true })
    const html = renderFixture('basic-cell')
    const mark = html.indexOf('<meta name="quarto-isolation" content="auto">')
    expect(mark).toBeGreaterThan(0)
    expect(mark, 'the service worker reads the page up to the mark').toBeLessThan(html.indexOf('id="qpyodide-styles"'))
    expect(config(html).isolationWorker).toBe('./qpyodide-isolation-worker.js')
    expect(existsSync(worker)).toBe(true)
  })

  it('cross-origin-isolation: true says so in the mark', () => {
    expect(renderFixture('isolation-true')).toContain('<meta name="quarto-isolation" content="true">')
  })

  it.each(['isolation-false', 'isolation-one-file'])('%s has neither the mark nor the file', (name) => {
    const worker = 'tests/_fixtures/qpyodide-isolation-worker.js'
    rmSync(worker, { force: true })
    const html = renderFixture(name)
    expect(html).not.toContain('<meta name="quarto-isolation"')
    expect(config(html).isolationWorker).toBe(undefined)
    expect(existsSync(worker)).toBe(false)
  })

  it('warns about an unknown cross-origin-isolation value and goes on with auto', () => {
    const { html, log } = renderFixtureWithLog('isolation-unknown')
    expect(log).toContain('cross-origin-isolation: maybe')
    expect(html).toContain('<meta name="quarto-isolation" content="auto">')
  })

  it('normalises a relative base-url with a build variant', () => {
    const html = renderFixture('meta-base-url')
    expect(config(html).indexURL).toBe('pyodide/debug/')
    expect(cheerio.load(html)('link[rel="preconnect"]')).toHaveLength(0)
  })

  it('warns when version and base-url are both set, and uses base-url', () => {
    const { html, log } = renderFixtureWithLog('meta-version-and-base-url')
    expect(log).toContain('Please do not specify both `base-url` and `version`')
    expect(config(html).indexURL).toBe('https://example.test/pyodide/full/')
    expect(cheerio.load(html)('link[rel="preconnect"]').attr('href')).toBe('https://example.test')
  })

  it('warns about versions older than 0.27', () => {
    const { log } = renderFixtureWithLog('meta-old-version')
    expect(log).toMatch(/0\.26\.4.*0\.27/)
  })

  it('warns about an old release named in base-url', () => {
    const { log } = renderFixtureWithLog('meta-base-url-old')
    expect(log).toMatch(/0\.26\.4.*0\.27/)
  })

  it('does not warn about a base-url that names no release', () => {
    const { log } = renderFixtureWithLog('meta-base-url')
    expect(log).not.toMatch(/older than/)
  })

  it('does not warn about the default version', () => {
    const { log } = renderFixtureWithLog('basic-cell')
    expect(log).not.toMatch(/older than/)
  })

  it('applies cell-options defaults, with the cell winning', () => {
    const { cells } = config(renderFixture('meta-cell-options'))
    expect(cells.map((c) => c.options['editor-font-scale'])).toEqual(['0.8', '0.8'])
    expect(cells.map((c) => c.options.warning)).toEqual(['false', 'true'])
  })
})

describe('escaping', () => {
  it('keeps the page intact when cell code contains </script>', () => {
    const html = renderFixture('script-tag-in-code')
    const $ = cheerio.load(html)
    expect(config(html).cells[0].code).toBe('print("</script><!-- <script>")')
    expect($('script#qpyodide-worker-source')).toHaveLength(1)
    expect($('script#qpyodide-python-runtime')).toHaveLength(1)
    expect(html).not.toContain('print("</script>')
  })
})

describe('the expanded view', () => {
  it('is on every page with a cell to edit, unless the author turns it off', () => {
    const has = (name) => ['qpyodide.expandButton = ', '.qpyodide-expanded {'].map((part) => renderFixture(name).includes(part))
    expect(has('basic-cell')).toEqual([true, true])
    expect(has('no-expanded-view')).toEqual([false, false])
    expect(has('only-output')).toEqual([false, false])
  })
})

describe('formats', () => {
  it('revealjs defaults the editor font scale to 0.5', () => {
    const html = renderFixture('revealjs', 'revealjs')
    expect(config(html).cells[0].options['editor-font-scale']).toBe('0.5')
  })

  it('revealjs keeps the Python runtime intact although it indents the header', () => {
    const $ = cheerio.load(renderFixture('revealjs', 'revealjs'))
    expect(JSON.parse($('script#qpyodide-python-runtime').text())).toBe(source('qpyodide_runtime.py'))
  })

  it('adds nothing to a page without cells', () => {
    const html = renderFixture('no-cells')
    const $ = cheerio.load(html)
    expect(html).not.toContain('qpyodideConfig')
    expect($('#qpyodide-worker-source')).toHaveLength(0)
    expect(html).not.toContain('monaco-editor')
  })
})

describe('formats without JavaScript', () => {
  it('EPUB keeps a cell as a plain code block, with nothing of the page runtime', () => {
    const text = renderEpubText('basic-cell')
    expect(text).toMatch(/<pre[^>]*>[\s\S]*1 \+ 1[\s\S]*<\/pre>/)
    expect(text).not.toContain('qpyodide')
  })
})
