import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

describe('output renderer', () => {
  let ctx
  let q
  let c
  let r
  let frames
  let opts
  const schedule = (fn) => frames.push(fn)

  const make = (options = {}, extra = {}) => {
    opts = { label: 'cell-1', results: 'markup', output: 'true', message: 'true', comment: '', ...options }
    r = new q.OutputRenderer(c, opts, { schedule, loadMarked: async () => ({ parse: (s) => `<p>${s}</p>` }), ...extra })
    return r
  }

  beforeEach(() => {
    frames = []
    ctx = loadBrowserScripts(['qpyodide-output.js'], { bodyHtml: '<div id="out"></div>', runScripts: 'dangerously' })
    q = ctx.qpyodide
    c = ctx.document.getElementById('out')
    make()
  })

  it('lets the long column names of a data frame break at an underscore', async () => {
    await r.display({ 'text/html': '<table class="dataframe"><thead><tr><th></th><th>flipper_length_mm</th></tr></thead><tbody><tr><th>row_1</th><td>a_b</td></tr></tbody></table>' }, {})
    const [, name, row] = c.querySelectorAll('th')
    expect(name.innerHTML).toBe('flipper_<wbr>length_<wbr>mm')
    expect(name.textContent).toBe('flipper_length_mm')
    expect(row.innerHTML + c.querySelector('td').innerHTML).toBe('row_1a_b')
  })

  describe('data frames', () => {
    const cells = (tag, values) => values.map((value) => `<${tag}>${value}</${tag}>`).join('')
    const frame = (names, rows, types = '') => `<table class="dataframe"><thead><tr>${cells('th', names)}</tr>${types}</thead><tbody>${rows.map(([label, ...values]) => `<tr>${label === null ? '' : `<th>${label}</th>`}${cells('td', values)}</tr>`).join('')}</tbody></table>`
    const shown = async (options, html, types) => {
      c.replaceChildren()
      await make(options).display({ 'text/html': html }, types ? { 'text/html': { types } } : {})
      return [...c.querySelectorAll('tr')].map((row) => [...row.cells].map((cell) => cell.textContent).join(' '))
    }
    const pandas = frame(['', 'a', 'b'], [[0, 1, 2], ['...', '...', '...'], [9, 3, 4]])

    it("keeps a table's scoped style to the table", async () => {
    await r.display({ 'text/html': '<div><style scoped>th { text-align: right }</style><table class="dataframe"></table></div>' }, {})
    await r.display({ 'text/html': '<style>.mine { color: red }</style>' }, {})
    expect([...c.querySelectorAll('style')].map((style) => style.textContent)).toEqual(['@scope { th { text-align: right } }', '.mine { color: red }'])
  })

  it('lose their row numbers, but no names, with row-numbers: false', async () => {
      const without = { 'row-numbers': 'false' }
      expect(await shown({}, pandas)).toEqual([' a b', '0 1 2', '... ... ...', '9 3 4'])
      expect(await shown(without, pandas)).toEqual(['a b', '1 2', '... ...', '3 4'])
      expect(await shown(without, frame(['', 'a'], [['mean', 1], [2, 3]]))).toEqual([' a', 'mean 1', '2 3'])
      expect(await shown(without, frame(['a'], [[null, 1]]))).toEqual(['a', '1'])
    })

    it('have the types of their columns with column-types', async () => {
      const polars = frame(['a'], [[null, 1]], '<tr><td>i64</td></tr>')
      expect(await shown({}, pandas, ['int64', 'object'])).toHaveLength(4)
      expect((await shown({ 'column-types': 'true' }, pandas, ['int64', 'object']))[1]).toBe(' int64 object')
      expect((await shown({ 'column-types': 'true', 'row-numbers': 'false' }, pandas, ['int64', 'object']))[1]).toBe('int64 object')
      expect((await shown({ 'column-types': 'true' }, frame(['', 'a', '...', 'z'], [[0, 1, '...', 2]]), ['int64', 'bool', 'bool', 'object']))[1]).toBe(' int64  object')
      expect(await shown({ 'column-types': 'true' }, polars, ['Int64'])).toEqual(['a', 'i64', '1'])
      expect(await shown({ 'column-types': 'false' }, polars)).toEqual(['a', '1'])
    })
  })

  it('marks the sides that hide part of a wide table', async () => {
    let measure
    ctx.ResizeObserver = class { constructor(fn) { measure = () => fn([{ contentRect: { width: 100 } }]) } observe() {} disconnect() {} }
    await r.display({ 'text/html': '<table class="dataframe"><tbody><tr><td>1</td></tr></tbody></table>' }, {})
    const output = c.querySelector('.qpyodide-output-html')
    const size = (scrollWidth, clientWidth) => Object.defineProperties(output, { scrollWidth: { value: scrollWidth, configurable: true }, clientWidth: { value: clientWidth, configurable: true } })
    const marked = () => ['left', 'right'].filter((side) => output.classList.contains(`qpyodide-more-${side}`))
    size(300, 100)
    measure()
    expect(marked()).toEqual(['right'])
    output.scrollLeft = 50
    output.dispatchEvent(new ctx.Event('scroll'))
    expect(marked()).toEqual(['left', 'right'])
    output.scrollLeft = 200
    output.dispatchEvent(new ctx.Event('scroll'))
    expect(marked()).toEqual(['left'])
    size(100, 100)
    output.scrollLeft = 0
    measure()
    expect(marked()).toEqual([])
  })

  // Vega and plotly size a chart when the window resizes. One drawn in a
  // hidden tab has no width, and showing the tab does not resize the window.
  it('tells charts to resize when hidden output gets a width', async () => {
    let watch
    ctx.ResizeObserver = class { constructor(fn) { watch = (width) => fn([{ contentRect: { width } }]) } observe() {} disconnect() {} }
    let resizes = 0
    ctx.addEventListener('resize', () => { resizes += 1 })
    await r.display({ 'text/html': '<div class="chart"></div><script>1</script>' }, {})
    watch(0)
    expect(resizes).toBe(0)
    watch(600)
    expect(resizes).toBe(1)
    watch(500)
    expect(resizes, 'the window did that itself').toBe(1)
  })

  it('picks the richest mime', () => {
    expect(q.pickMime({ 'text/plain': 'a', 'image/png': 'b' })).toBe('image/png')
    expect(q.pickMime({ 'text/plain': 'a', 'text/html': 'b' })).toBe('text/html')
    expect(q.pickMime({ 'text/plain': 'a', 'text/markdown': 'b', 'text/latex': 'c' })).toBe('text/markdown')
    expect(q.pickMime({ 'application/x-unknown': 'a' })).toBe(null)
    expect(q.pickMime({})).toBe(null)
  })

  it('escapes stdout', () => {
    r.stream('stdout', '<b>x</b>')
    r.flush()
    expect(c.querySelector('b')).toBe(null)
    expect(c.textContent).toBe('<b>x</b>')
  })

  it('waits for the scheduled frame', () => {
    r.stream('stdout', 'a')
    expect(c.textContent).toBe('')
    frames.shift()()
    expect(c.textContent).toBe('a')
  })

  it('schedules one frame for many chunks', () => {
    r.stream('stdout', 'a')
    r.stream('stdout', 'b')
    expect(frames).toHaveLength(1)
  })

  it('merges same-stream chunks into one pre', () => {
    r.stream('stdout', 'a')
    r.flush()
    r.stream('stdout', 'b')
    r.flush()
    expect(c.querySelectorAll('pre')).toHaveLength(1)
    expect(c.textContent).toBe('ab')
  })

  it('keeps stdout, stderr, stdout as three blocks in order', () => {
    r.stream('stdout', 'a')
    r.stream('stderr', 'b')
    r.stream('stdout', 'c')
    r.flush()
    expect([...c.children].map((e) => e.className)).toEqual([
      'qpyodide-output-stdout', 'qpyodide-output-stderr', 'qpyodide-output-stdout',
    ])
    expect([...c.children].map((e) => e.textContent)).toEqual(['a', 'b', 'c'])
  })

  it('truncates beyond maxLines', () => {
    make({}, { maxLines: 3 })
    r.stream('stdout', '1\n2\n3\n4\n5\n')
    r.flush()
    expect(c.querySelector('.qpyodide-output-stdout').textContent).toBe('1\n2\n3\n')
    expect(c.querySelector('.qpyodide-output-truncated').textContent).toBe('Output truncated: 2 more lines not shown.')
  })

  it('keeps counting dropped lines across later chunks', () => {
    make({}, { maxLines: 1 })
    r.stream('stdout', 'a\nb\n')
    r.flush()
    r.stream('stderr', 'c\nd\n')
    r.flush()
    expect(c.querySelectorAll('.qpyodide-output-truncated')).toHaveLength(1)
    expect(c.querySelector('.qpyodide-output-truncated').textContent).toBe('Output truncated: 3 more lines not shown.')
    expect(c.querySelector('.qpyodide-output-stderr')).toBe(null)
  })

  it('truncates a long plain-text value by lines', async () => {
    make({}, { maxLines: 2 })
    await r.display({ 'text/plain': 'a\nb\nc\nd' }, {})
    expect(c.querySelector('.qpyodide-output-text').textContent).toBe('a\nb\n')
    expect(c.querySelector('.qpyodide-output-truncated').textContent).toBe('Output truncated: 2 more lines not shown.')
  })

  it('truncates a long single-line value by characters', async () => {
    make({}, { maxChars: 5 })
    await r.display({ 'text/plain': 'x'.repeat(1005) }, {})
    expect(c.querySelector('.qpyodide-output-text').textContent).toBe('xxxxx')
    expect(c.querySelector('.qpyodide-output-truncated').textContent).toBe('Output truncated: 1,000 more characters not shown.')
  })

  it('stops adding displays after maxDisplays and counts the rest', async () => {
    make({}, { maxDisplays: 2 })
    for (let i = 0; i < 5; i++) await r.display({ 'text/plain': String(i) }, {})
    expect([...c.querySelectorAll('.qpyodide-output-text')].map((e) => e.textContent)).toEqual(['0', '1'])
    expect(c.querySelectorAll('.qpyodide-output-truncated')).toHaveLength(1)
    expect(c.querySelector('.qpyodide-output-truncated').textContent).toBe('Output truncated: 3 more outputs not shown.')
    r.clear()
    await r.display({ 'text/plain': 'again' }, {})
    expect(c.textContent).toBe('again')
  })

  it('truncates beyond maxChars', () => {
    make({}, { maxChars: 4 })
    r.stream('stdout', 'abcdef\ngh\n')
    r.flush()
    expect(c.querySelector('.qpyodide-output-stdout').textContent).toBe('abcd')
    expect(c.querySelector('.qpyodide-output-truncated').textContent).toBe('Output truncated: 2 more lines not shown.')
  })

  it('prefixes stdout lines with comment, across chunks', () => {
    make({ comment: '## ' })
    r.stream('stdout', 'a\nb')
    r.stream('stdout', 'c\n')
    r.flush()
    expect(c.textContent).toBe('## a\n## bc\n')
  })

  it('does not prefix stderr with comment', () => {
    make({ comment: '## ' })
    r.stream('stderr', 'w\n')
    r.flush()
    expect(c.textContent).toBe('w\n')
  })

  it('hides stderr when message is false', () => {
    make({ message: 'false' })
    r.stream('stderr', 'warn')
    r.stream('stdout', 'ok')
    r.flush()
    expect(c.textContent).toBe('ok')
  })

  it('hides streams and displays but not errors when results is hide', async () => {
    make({ results: 'hide' })
    r.stream('stdout', 'a')
    r.flush()
    await r.display({ 'text/plain': '2' }, {})
    r.error({ name: 'ValueError', message: 'bad', traceback: 'Traceback\nValueError: bad', interrupted: false })
    expect(c.querySelector('.qpyodide-output-stdout')).toBe(null)
    expect(c.querySelector('.qpyodide-output-text')).toBe(null)
    expect(c.querySelector('.qpyodide-output-error').textContent).toContain('ValueError: bad')
  })

  it('hides streams and displays when output is false', async () => {
    make({ output: 'false' })
    r.stream('stdout', 'a')
    r.flush()
    await r.display({ 'text/plain': '2' }, {})
    expect(c.children).toHaveLength(0)
  })

  it('renders stdout as HTML when results is asis', () => {
    make({ results: 'asis' })
    r.stream('stdout', '<i>x')
    r.stream('stdout', '</i>')
    r.flush()
    expect(c.querySelector('.qpyodide-output-asis i').textContent).toBe('x')
  })

  it('shows plain text displays escaped in a pre', async () => {
    await r.display({ 'text/plain': '<b>2</b>' }, {})
    expect(c.querySelector('pre.qpyodide-output-text').textContent).toBe('<b>2</b>')
    expect(c.querySelector('b')).toBe(null)
  })

  it('flushes pending stream text before a display so order is kept', async () => {
    r.stream('stdout', 'before')
    await r.display({ 'text/plain': 'value' }, {})
    r.stream('stdout', 'after')
    r.flush()
    expect([...c.children].map((e) => e.textContent)).toEqual(['before', 'value', 'after'])
  })

  it('runs html scripts in order', async () => {
    await r.display({ 'text/html': '<div id="h"></div><script>window.o=[1]</script><script>window.o.push(2)</script>' }, {})
    expect(ctx.window.o).toEqual([1, 2])
    expect(c.querySelector('.qpyodide-output-html #h')).not.toBe(null)
  })

  it('waits for an external script to load or fail before running the next', async () => {
    // jsdom fetches nothing, so play the browser: fail each external script
    // on the next task, and record whether the inline one ran before that.
    const order = []
    new ctx.MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.tagName === 'SCRIPT' && node.hasAttribute('src')) {
            setTimeout(() => {
              if (!node.isConnected) return
              order.push(`failed, after=${ctx.window.after}`)
              node.dispatchEvent(new ctx.Event('error'))
            }, 5)
          }
        }
      }
    }).observe(c, { childList: true, subtree: true })
    await r.display({
      'text/html': '<script src="https://example.invalid/missing.js"></script><script>window.after = true</script>',
    }, {})
    expect(order).toEqual(['failed, after=undefined'])
    expect(ctx.window.after).toBe(true)
  })

  it('hides define.amd while scripts run and restores it', async () => {
    const amd = {}
    ctx.window.eval('window.define = function () {}')
    ctx.window.define.amd = amd
    await r.display({ 'text/html': '<script>window.seen = typeof define.amd</script>' }, {})
    expect(ctx.window.seen).toBe('undefined')
    expect(ctx.window.define.amd).toBe(amd)
  })

  it('hides an AMD loader that arrives while scripts run, too', async () => {
    const amd = {}
    const shown = r.display({ 'text/html': '<script src="https://example.invalid/slow.js"></script>' }, {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    ctx.window.eval('window.define = function () {}')
    ctx.window.define.amd = amd
    ctx.qpyodide.noticeAmdLoader()
    expect(ctx.window.define.amd).toBe(undefined)
    r.clear()
    await Promise.race([shown, new Promise((resolve) => setTimeout(resolve, 200))])
    expect(ctx.window.define.amd).toBe(amd)
    // With no scripts running there is nothing to hide it from.
    ctx.qpyodide.noticeAmdLoader()
    expect(ctx.window.define.amd).toBe(amd)
  })

  it('clearing output mid-load stops its scripts and restores define.amd', async () => {
    // jsdom never loads the external script, like a slow CDN; the reader
    // re-runs the cell before it arrives.
    const amd = {}
    ctx.window.eval('window.define = function () {}')
    ctx.window.define.amd = amd
    const shown = r.display({
      'text/html': '<script src="https://example.invalid/slow.js"></script><script>window.ranAfterClear = true</script>',
    }, {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ctx.window.define.amd).toBe(undefined)
    r.clear()
    await Promise.race([shown, new Promise((resolve) => setTimeout(resolve, 200))])
    expect(ctx.window.define.amd).toBe(amd)
    expect(ctx.window.ranAfterClear).toBe(undefined)
  })

  it('shows png in a figure with logical width and a download button', async () => {
    await r.display({ 'image/png': 'AAAA' }, { width: 320, height: 240 })
    const img = c.querySelector('figure.qpyodide-figure img')
    expect(img.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(img.style.width).toBe('320px')
    const button = c.querySelector('.qpyodide-figure-download')
    expect(button.getAttribute('aria-label')).toBe('Download image')
    expect(button.tagName).toBe('BUTTON')
  })

  it('downloads the image as <label>-<index>.<ext>', async () => {
    await r.display({ 'image/png': 'AAAA' }, {})
    await r.display({ 'image/jpeg': 'BBBB' }, {})
    const clicked = []
    ctx.HTMLAnchorElement.prototype.click = function () {
      clicked.push([this.download, this.getAttribute('href')])
    }
    c.querySelectorAll('.qpyodide-figure-download').forEach((button) => button.click())
    expect(clicked).toEqual([
      ['cell-1-1.png', 'data:image/png;base64,AAAA'],
      ['cell-1-2.jpg', 'data:image/jpeg;base64,BBBB'],
    ])
  })

  it('out-width overrides the logical width', async () => {
    make({ 'out-width': '50%', 'out-height': '200px' })
    await r.display({ 'image/png': 'AAAA' }, { width: 320, height: 240 })
    const img = c.querySelector('img')
    expect(img.style.width).toBe('50%')
    expect(img.style.height).toBe('200px')
  })

  it('adds fig-cap as figcaption', async () => {
    make({ 'fig-cap': 'A <plot>' })
    await r.display({ 'image/png': 'AAAA' }, {})
    expect(c.querySelector('figure figcaption').textContent).toBe('A <plot>')
    expect(c.querySelector('img').getAttribute('alt')).toBe('A <plot>')
  })

  it('uses fig-alt for the alt text, keeping fig-cap as the caption', async () => {
    make({ 'fig-cap': 'Squares', 'fig-alt': 'Bars rising from left to right' })
    await r.display({ 'image/png': 'AAAA' }, {})
    expect(c.querySelector('img').getAttribute('alt')).toBe('Bars rising from left to right')
    expect(c.querySelector('figure figcaption').textContent).toBe('Squares')
  })

  it('shows svg as a base64 data url, including non-ASCII text', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>π → ✓</text></svg>'
    await r.display({ 'image/svg+xml': svg }, {})
    const src = c.querySelector('img').getAttribute('src')
    expect(src.startsWith('data:image/svg+xml;base64,')).toBe(true)
    const decoded = Buffer.from(src.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8')
    expect(decoded).toBe(svg)
  })

  it('renders markdown with loadMarked', async () => {
    await r.display({ 'text/markdown': '**b**', 'text/plain': 'x' }, {})
    expect(c.querySelector('.qpyodide-output-markdown p').textContent).toBe('**b**')
  })

  it('falls back to the markdown source when marked cannot load', async () => {
    make({}, { loadMarked: () => Promise.reject(new Error('offline')) })
    await r.display({ 'text/markdown': '**b**' }, {})
    expect(c.querySelector('.qpyodide-output-markdown').textContent).toBe('**b**')
  })

  it('typesets latex when MathJax exists, else shows text', async () => {
    await r.display({ 'text/latex': '$x^2$' }, {})
    expect(c.querySelector('.qpyodide-output-latex').textContent).toBe('$x^2$')
    const typeset = []
    ctx.MathJax = { typesetPromise: async (elements) => { typeset.push(...elements) } }
    await r.display({ 'text/latex': '$y$' }, {})
    expect(typeset).toEqual([c.querySelectorAll('.qpyodide-output-latex')[1]])
  })

  it('hands MathJax the TeX delimiters it reads by default', async () => {
    // MathJax's default inline delimiter is \\( \\), not $, and Quarto loads it
    // with no configuration; IPython's Latex() output usually uses $.
    const seen = []
    ctx.MathJax = { typesetPromise: async (elements) => { seen.push(...elements.map((e) => e.textContent)) } }
    await r.display({ 'text/latex': '$a$ and $$b$$, \\$5 and \\(c\\)' }, {})
    expect(seen).toEqual(['\\(a\\) and \\[b\\], \\$5 and \\(c\\)'])
  })

  it('renders an error traceback in a pre', () => {
    r.error({ name: 'ZeroDivisionError', message: 'division by zero', traceback: 'Traceback (most recent call last):\nZeroDivisionError: division by zero', interrupted: false })
    const box = c.querySelector('.qpyodide-output-error')
    expect(box.querySelector('pre').textContent).toBe('Traceback (most recent call last):\nZeroDivisionError: division by zero')
  })

  it('renders an error without a traceback as name and message', () => {
    r.error({ name: 'Error', message: 'worker crashed', traceback: '', interrupted: false })
    expect(c.querySelector('.qpyodide-output-error').textContent).toBe('worker crashed')
  })

  it('renders a startup error as Python couldn\'t start', () => {
    r.error({ name: 'StartupError', message: 'Failed to fetch', traceback: '', interrupted: false })
    expect(c.querySelector('.qpyodide-output-error').textContent).toBe("Python couldn't start: Failed to fetch")
  })

  it('renders an interrupted error as the short line only', () => {
    r.error({ name: 'KeyboardInterrupt', message: 'Execution interrupted.', traceback: '', interrupted: true })
    expect(c.querySelector('.qpyodide-output-error').textContent).toBe('Execution interrupted.')
  })

  it('flushes pending stream text before an error', () => {
    r.stream('stdout', 'partial')
    r.error({ name: 'E', message: 'm', traceback: 'tb', interrupted: false })
    expect([...c.children].map((e) => e.className)).toEqual(['qpyodide-output-stdout', 'qpyodide-output-error'])
  })

  it('notice adds a status line', () => {
    r.notice('Stopped.')
    expect(c.querySelector('.qpyodide-output-notice').textContent).toBe('Stopped.')
  })

  it('clear empties the container and resets truncation', () => {
    make({}, { maxLines: 1 })
    r.stream('stdout', 'a\nb\n')
    r.flush()
    r.clear()
    expect(c.children).toHaveLength(0)
    r.stream('stdout', 'c\n')
    r.flush()
    expect(c.textContent).toBe('c\n')
    expect(c.querySelector('.qpyodide-output-truncated')).toBe(null)
  })

  it('clear drops stream text still waiting for a frame', () => {
    r.stream('stdout', 'stale')
    r.clear()
    frames.forEach((fn) => fn())
    expect(c.textContent).toBe('')
  })

  describe('input', () => {
    const submit = (text) => {
      c.querySelector('input').value = text
      c.querySelector('form').dispatchEvent(new ctx.Event('submit', { bubbles: true, cancelable: true }))
    }

    it('asks after earlier output and keeps the prompt and answer as text', () => {
      const answers = []
      r.stream('stdout', 'before\n')
      r.input('Name <b>? ', (text) => answers.push(text))
      expect(c.children[0].textContent).toBe('before\n')
      expect(c.querySelector('label').textContent).toBe('Name <b>? ')
      submit('Ada <i>')
      expect(answers).toEqual(['Ada <i>'])
      expect(c.querySelector('form')).toBe(null)
      expect(c.querySelector('.qpyodide-output-input').textContent).toBe('Name <b>? Ada <i>')
      r.stream('stdout', 'after\n')
      r.flush()
      expect(c.lastElementChild.textContent).toBe('after\n')
    })

    it('has an Enter button and marks the answer apart from the question', () => {
      r.input('Name? ', () => {})
      const button = c.querySelector('form button')
      expect(button.type).toBe('submit')
      expect(button.textContent.trim()).toBe('Enter')
      submit('Ada')
      expect(c.querySelector('.qpyodide-output-input-answer').textContent).toBe('Ada')
    })

    it('names the box when there is no prompt', () => {
      r.input('', () => {})
      expect(c.querySelector('input').getAttribute('aria-label')).toBe('Input for Python')
    })

    it('endInput takes away a box nobody answered', () => {
      r.input('Name? ', () => {})
      r.endInput()
      expect(c.querySelector('form')).toBe(null)
      expect(c.querySelector('.qpyodide-output-input').textContent).toBe('Name? ')
    })

    it('still asks when output is hidden, then leaves nothing behind', () => {
      make({ results: 'hide' })
      r.input('Name? ', () => {})
      submit('Ada')
      expect(c.textContent).toBe('')
    })
  })
})
