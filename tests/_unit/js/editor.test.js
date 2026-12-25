import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

class FakeEditor {
  constructor(element, options) {
    this.element = element
    this.options = options
    this.value = options.value
    this.selection = ''
    this.position = { lineNumber: 1, column: 1 }
    this.commands = new Map()
    this.focusHandlers = []
    this.sizeHandlers = []
    this.decorations = []
    this.edits = []
    this.contentHeight = 57
    this.layouts = 0
    const editor = this
    this.model = {
      eol: null,
      setEOL(value) { this.eol = value },
      getValueInRange() { return editor.selection },
      getLineContent(n) { return editor.value.split('\n')[n - 1] },
      getLineCount() { return editor.value.split('\n').length },
    }
  }

  getValue() { return this.value }
  setValue(value) { this.value = value }
  getModel() { return this.model }
  getSelection() { return {} }
  getPosition() { return this.position }
  setPosition(position) { this.position = position }
  executeEdits(source, edits) { this.edits.push(...edits) }
  addCommand(keybinding, handler) { this.commands.set(keybinding, handler) }
  trigger() {}
  onDidChangeModelContent(handler) { this.changeHandler = handler }
  onDidFocusEditorText(handler) { this.focusHandlers.push(handler) }
  onDidContentSizeChange(handler) { this.sizeHandlers.push(handler) }
  onDidLayoutChange(handler) { this.layoutHandler = handler }
  getLayoutInfo() { return { contentLeft: this.contentLeft ?? 42 } }
  getContentHeight() { return this.contentHeight }
  layout() { this.layouts += 1 }
  createDecorationsCollection(decorations) { this.decorations.push(...decorations) }
  updateOptions(options) { Object.assign(this.options, options) }
  focus() { this.focusHandlers.forEach((handler) => handler()) }
}

function fakeMonaco() {
  const created = []
  return {
    created,
    KeyMod: { Shift: 1024, CtrlCmd: 2048 },
    KeyCode: { Enter: 3 },
    Range: class { constructor(a, b, c, d) { this.startLineNumber = a; this.startColumn = b; this.endLineNumber = c; this.endColumn = d } },
    Position: class { constructor(lineNumber, column) { this.lineNumber = lineNumber; this.column = column } },
    editor: {
      EndOfLineSequence: { LF: 0, CRLF: 1 },
      create(element, options) {
        const editor = new FakeEditor(element, options)
        created.push(editor)
        return editor
      },
    },
  }
}

const OPTIONS = {
  label: 'cell-1',
  'read-only': 'false',
  'editor-quick-suggestions': 'true',
  'editor-word-wrap': 'true',
  'editor-font-scale': '1',
  'editor-max-height': '',
  'editor-code-line-numbers': '',
}

describe('editor helpers', () => {
  let ctx
  let q

  beforeEach(() => {
    ctx = loadBrowserScripts(['qpyodide-theme.js', 'qpyodide-editor.js'], { bodyHtml: '<div id="e" style="font-size: 20px"></div>' })
    q = ctx.qpyodide
  })

  const accepted = ['1', '12', '1,3', '1-5', '1,3-5,7', '2-4,9']
  const rejected = ['', 'a', '1-', '-1', '1,', '1,,2', '1 - 5', '1;2']

  it.each(accepted)('isValidCodeLineNumbers accepts %s', (input) => {
    expect(q.isValidCodeLineNumbers(input)).toBe(true)
  })

  it.each(rejected)('isValidCodeLineNumbers rejects %s', (input) => {
    expect(q.isValidCodeLineNumbers(input)).toBe(false)
  })

  it('parseCodeLineNumbers expands ranges and ignores whitespace', () => {
    expect([...q.parseCodeLineNumbers('1, 3-5')]).toEqual([1, 3, 4, 5])
  })

  it('scaledFontSize multiplies the element font size', () => {
    expect(q.scaledFontSize(ctx.document.getElementById('e'), '0.5')).toBe(10)
  })

  it('scaledFontSize uses --r-main-font-size on revealjs pages', () => {
    ctx.document.body.classList.add('reveal')
    const element = ctx.document.getElementById('e')
    element.style.setProperty('--r-main-font-size', '40px')
    expect(q.scaledFontSize(element, '0.5')).toBe(20)
  })

  it('scaledFontSize falls back to 16 when the size is not a number', () => {
    ctx.document.body.classList.add('reveal')
    expect(q.scaledFontSize(ctx.document.getElementById('e'), '1')).toBe(16)
  })
})

/** jsdom fetches nothing, so say that each script and stylesheet arrived. */
function fakeDownloads(ctx) {
  const urls = []
  new ctx.MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      if (!node.src && !node.href) continue
      urls.push(node.src || node.href)
      node.dispatchEvent(new ctx.Event('load'))
    }
  }).observe(ctx.document.head, { childList: true })
  return urls
}

describe('createEditor', () => {
  let ctx
  let q
  let monaco
  let element
  let ran
  let downloads

  const create = async (options = {}, code = 'x = 1\ny = 2') => {
    const editor = await q.createEditor(element, {
      code,
      options: { ...OPTIONS, ...options },
      onRunAll: (text) => ran.push(['all', text]),
      onRunSelection: (text) => ran.push(['selection', text]),
    })
    return editor
  }

  beforeEach(() => {
    monaco = fakeMonaco()
    ran = []
    ctx = loadBrowserScripts(['qpyodide-theme.js', 'qpyodide-editor.js'], {
      bodyHtml: '<div id="e" style="font-size: 20px"></div>',
      globals: {
        monaco,
        require: (deps, callback) => callback(),
      },
    })
    q = ctx.qpyodide
    downloads = fakeDownloads(ctx)
    ctx.require.config = (config) => { ctx.required = config }
    element = ctx.document.getElementById('e')
  })

  it('creates a python editor with the cell options', async () => {
    await create({ 'read-only': 'true', 'editor-quick-suggestions': 'false', 'editor-word-wrap': 'false', 'editor-font-scale': '0.5' })
    expect(monaco.created[0].options).toMatchObject({
      value: 'x = 1\ny = 2',
      language: 'python',
      readOnly: true,
      quickSuggestions: false,
      wordWrap: 'off',
      fontSize: 10,
      theme: 'vs',
      automaticLayout: true,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
    })
  })

  it('defaults to an editable, wrapping editor with suggestions', async () => {
    await create()
    await create({ 'editor-quick-suggestions': undefined })
    for (const { options } of monaco.created) expect(options).toMatchObject({ readOnly: false, quickSuggestions: true, wordWrap: 'on' })
  })

  it('lets the page scroll on when the pointer is over an editor', async () => {
    await create()
    expect(monaco.created[0].options.scrollbar).toMatchObject({ alwaysConsumeMouseWheel: false })
  })

  it('types into a text field, which keyboard shortcuts of the page leave alone', async () => {
    await create()
    expect(monaco.created[0].options).toMatchObject({ editContext: false })
  })

  it('tells the page where the code starts, so output can line up with it', async () => {
    await create()
    expect(element.parentElement.style.getPropertyValue('--qpyodide-gutter')).toBe('42px')
    // More digits in the line numbers push the code along.
    monaco.created[0].contentLeft = 50
    monaco.created[0].layoutHandler()
    expect(element.parentElement.style.getPropertyValue('--qpyodide-gutter')).toBe('50px')
  })

  it('starts in vs-dark on a dark page', async () => {
    ctx.document.body.classList.add('quarto-dark')
    await create()
    expect(monaco.created[0].options.theme).toBe('vs-dark')
  })

  it('sets the model EOL to LF', async () => {
    await create()
    expect(monaco.created[0].model.eol).toBe(monaco.editor.EndOfLineSequence.LF)
  })

  it('sizes the element to the content height plus 2', async () => {
    const editor = await create()
    expect(element.style.height).toBe('59px')
    editor.contentHeight = 100
    editor.sizeHandlers.forEach((handler) => handler())
    expect(element.style.height).toBe('102px')
  })

  it('caps the height at editor-max-height, which the expanded view can lift', async () => {
    const editor = await create({ 'editor-max-height': '80' })
    editor.contentHeight = 500
    editor.sizeHandlers.forEach((handler) => handler())
    expect([element.style.height, element.style.maxHeight]).toEqual(['502px', '80px'])
  })

  it('highlights lines from editor-code-line-numbers', async () => {
    const editor = await create({ 'editor-code-line-numbers': '1, 3-4' })
    expect(editor.decorations.map((d) => d.range.startLineNumber)).toEqual([1, 3, 4])
    expect(editor.decorations[0].options).toEqual({ isWholeLine: true, className: 'qpyodide-editor-highlight-line' })
  })

  it('ignores an invalid editor-code-line-numbers value', async () => {
    const warnings = []
    ctx.console.warn = (...args) => warnings.push(args.join(' '))
    const editor = await create({ 'editor-code-line-numbers': '1-' })
    expect(editor.decorations).toEqual([])
    expect(warnings).toHaveLength(1)
  })

  it('Shift+Enter runs all the code', async () => {
    const editor = await create()
    editor.focus()
    editor.commands.get(monaco.KeyMod.Shift | monaco.KeyCode.Enter)()
    expect(ran).toEqual([['all', 'x = 1\ny = 2']])
  })

  it('Ctrl/Cmd+Enter runs the selection', async () => {
    const editor = await create()
    editor.focus()
    editor.selection = 'y = 2'
    editor.commands.get(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter)()
    expect(ran).toEqual([['selection', 'y = 2']])
  })

  it('Ctrl/Cmd+Enter without a selection runs the current line and moves down', async () => {
    const editor = await create()
    editor.focus()
    editor.commands.get(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter)()
    expect(ran).toEqual([['selection', 'x = 1']])
    expect(editor.position.lineNumber).toBe(2)
    expect(editor.edits).toEqual([])
  })

  it('Ctrl/Cmd+Enter on the last line adds a new line to move to', async () => {
    const editor = await create()
    editor.focus()
    editor.position = { lineNumber: 2, column: 1 }
    editor.commands.get(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter)()
    expect(ran).toEqual([['selection', 'y = 2']])
    expect(editor.edits).toHaveLength(1)
    expect(editor.position.lineNumber).toBe(3)
  })

  it('registers shortcuts on focus so each editor gets its own', async () => {
    const editor = await create()
    expect(editor.commands.size).toBe(0)
    editor.focus()
    expect(editor.commands.size).toBe(2)
  })

  it('adds the editor to qpyodide.editors', async () => {
    const editor = await create()
    expect(q.editors.has(editor)).toBe(true)
  })

  it('loadMonaco fetches the editor once, when it is first needed', async () => {
    const calls = []
    ctx.require = (deps, callback) => {
      calls.push(deps)
      callback()
    }
    ctx.require.config = (config) => calls.push(config)
    expect(downloads).toEqual([])
    await Promise.all([q.loadMonaco(), q.loadMonaco()])
    const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.58.0/min/vs'
    expect([...downloads].sort()).toEqual([`${base}/editor/editor.main.css`, `${base}/loader.js`])
    expect(calls).toHaveLength(2)
    expect({ ...calls[0].paths }).toEqual({ vs: base })
    expect([...calls[1]]).toEqual(['vs/editor/editor.main'])
  })

  it('uses the editor another extension set up, since a page can only have one', async () => {
    // quarto-webr loads its own version. Moving `vs` while that is under way
    // left the page without any editors.
    const calls = []
    ctx.require = (deps, callback) => {
      calls.push([...deps])
      callback()
    }
    ctx.require.config = (config) => calls.push(config)
    ctx.require.getConfig = () => ({ paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.47.0/min/vs' } })
    expect(await q.loadMonaco()).toBe(monaco)
    expect(downloads).toEqual([])
    expect(calls).toEqual([['vs/editor/editor.main']])
  })

  it('keeps the theme when the other extension adds an editor of its own', async () => {
    // Editors share one theme, and quarto-webr starts each of its own in light.
    ctx.document.body.classList.add('quarto-dark')
    let added
    const themes = []
    monaco.editor.onDidCreateEditor = (handler) => { added = handler }
    monaco.editor.setTheme = (theme) => themes.push(theme)
    ctx.require.getConfig = () => ({ paths: { vs: 'https://example.test/vs' } })
    await q.loadMonaco()
    added()
    expect(themes).toEqual(['vs-dark'])
  })

  it('our styles still win over the ones that arrive later', async () => {
    ctx.document.head.innerHTML = '<style id="qpyodide-styles"></style>'
    await q.loadStylesheet('https://example.test/late.css', { integrity: 'sha512-x', crossOrigin: 'anonymous' })
    const [first, second] = ctx.document.head.children
    expect([first.href, first.integrity, first.crossOrigin]).toEqual(['https://example.test/late.css', 'sha512-x', 'anonymous'])
    expect(second.id).toBe('qpyodide-styles')
  })
})
