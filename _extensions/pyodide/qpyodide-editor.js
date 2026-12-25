// quarto-pyodide editor: creates the Monaco editor for an interactive cell.
// Follows quarto-webr's qwebr-monaco-editor-element.js.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  qpyodide.editors = qpyodide.editors || new Set()

  const LINE_NUMBERS = /^(\d+(-\d+)?)(,\d+(-\d+)?)*$/

  /** Whether `s` reads like "1,3-5,7". */
  qpyodide.isValidCodeLineNumbers = function isValidCodeLineNumbers(s) {
    return LINE_NUMBERS.test(s)
  }

  /** "1, 3-5" -> [1, 3, 4, 5]. Whitespace is ignored. */
  qpyodide.parseCodeLineNumbers = function parseCodeLineNumbers(s) {
    const lines = []
    for (const part of String(s).replace(/\s/g, '').split(',')) {
      const [start, end = start] = part.split('-').map(Number)
      for (let line = start; line <= end; line++) lines.push(line)
    }
    return lines
  }

  /**
   * The editor's font size: the surrounding text size times the cell's
   * `editor-font-scale`. Slides size their text with `--r-main-font-size`.
   */
  qpyodide.scaledFontSize = function scaledFontSize(element, scale) {
    const property = document.body.classList.contains('reveal') ? '--r-main-font-size' : 'font-size'
    const size = parseFloat(getComputedStyle(element).getPropertyValue(property))
    const factor = Number(scale) > 0 ? Number(scale) : 1
    return (Number.isFinite(size) ? size : 16) * factor
  }

  const MONACO = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.58.0/min/vs'

  function arrived(node) {
    return new Promise((resolve, reject) => {
      node.addEventListener('load', resolve, { once: true })
      node.addEventListener('error', () => reject(new Error(`Could not load ${node.src || node.href}`)), { once: true })
    })
  }

  /**
   * Add a stylesheet from another server. In the page's head it would hold up
   * the first paint until that server answers. Goes before our own styles, so
   * that ours win.
   */
  qpyodide.loadStylesheet = function loadStylesheet(href, properties = {}) {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', ...properties, href })
    const loaded = arrived(link)
    document.head.insertBefore(link, document.getElementById('qpyodide-styles'))
    return loaded
  }

  let monacoPromise = null

  /**
   * Whether something else on the page, such as quarto-webr, has set up Monaco.
   * A page can only have one, so theirs has to do: pointing the loader at
   * another version while theirs loads breaks the editors of both.
   */
  const hasMonacoLoader = () => Boolean(globalThis.require?.getConfig?.()?.paths?.vs)

  async function fetchMonacoLoader() {
    const loader = Object.assign(document.createElement('script'), { src: `${MONACO}/loader.js` })
    const ready = arrived(loader).then(() => qpyodide.noticeAmdLoader?.())
    document.head.append(loader)
    // A plain-looking editor beats none, so carry on without the styles.
    const styled = qpyodide.loadStylesheet(`${MONACO}/editor/editor.main.css`).catch((error) => console.warn(`quarto-pyodide: ${error.message}`))
    await Promise.all([ready, styled])
    require.config({ paths: { vs: MONACO } })
  }

  async function fetchMonaco() {
    if (!hasMonacoLoader()) await fetchMonacoLoader()
    return new Promise((resolve, reject) => {
      require(['vs/editor/editor.main'], () => {
        const { monaco } = globalThis
        // All editors share one theme, so one made elsewhere can change ours.
        monaco.editor.onDidCreateEditor?.(() => monaco.editor.setTheme(qpyodide.monacoTheme()))
        resolve(monaco)
      }, reject)
    })
  }

  /** Load Monaco through its AMD loader, once, when it is first needed. */
  qpyodide.loadMonaco = function loadMonaco() {
    monacoPromise ??= fetchMonaco()
    return monacoPromise
  }

  /** Create the Monaco editor for one cell inside `container`. */
  qpyodide.createEditor = async function createEditor(container, { code, options, onRunAll, onRunSelection, onChange }) {
    const monaco = await qpyodide.loadMonaco()
    const editor = monaco.editor.create(container, {
      value: code,
      language: 'python',
      theme: qpyodide.monacoTheme(),
      automaticLayout: true,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontSize: qpyodide.scaledFontSize(container, options['editor-font-scale']),
      renderLineHighlight: 'none',
      hideCursorInOverviewRuler: true,
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      padding: { top: 8, bottom: 8 },
      // Short cells need no room for markers and folding next to the numbers.
      glyphMargin: false,
      folding: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 12,
      // Otherwise the page stops scrolling whenever the pointer is over a cell.
      scrollbar: { alwaysConsumeMouseWheel: false },
      // In Chrome, Monaco would otherwise type into a plain element. The shortcuts
      // of slides and of Quarto's search only spare text fields, and take the keys.
      editContext: false,
      readOnly: options['read-only'] === 'true',
      quickSuggestions: options['editor-quick-suggestions'] !== 'false',
      // Enter starts a new line after a word that is complete.
      acceptSuggestionOnEnter: 'smart',
      wordWrap: options['editor-word-wrap'] === 'true' ? 'on' : 'off',
    })

    // Windows line endings would reach Python as `\r\n`.
    editor.getModel().setEOL(monaco.editor.EndOfLineSequence.LF)

    editor.onDidChangeModelContent(() => onChange?.(editor.getValue()))

    // Grow with the code, up to editor-max-height. The extra 2 px keeps a
    // vertical scroll bar from appearing.
    const maxHeight = Number(options['editor-max-height'])
    const updateHeight = () => {
      const contentHeight = editor.getContentHeight() + 2
      const height = maxHeight > 0 ? Math.min(contentHeight, maxHeight) : contentHeight
      container.style.height = `${height}px`
      editor.layout()
    }
    editor.onDidContentSizeChange(updateHeight)
    updateHeight()

    // Output lines up with the code, wherever the line numbers push it.
    const updateGutter = () => {
      container.parentElement?.style.setProperty('--qpyodide-gutter', `${editor.getLayoutInfo().contentLeft}px`)
    }
    editor.onDidLayoutChange(updateGutter)
    updateGutter()

    const lineNumbers = String(options['editor-code-line-numbers'] || '').replace(/\s/g, '')
    if (lineNumbers) {
      if (qpyodide.isValidCodeLineNumbers(lineNumbers)) {
        editor.createDecorationsCollection(
          qpyodide.parseCodeLineNumbers(lineNumbers).map((line) => ({
            range: new monaco.Range(line, 1, line, 1),
            options: { isWholeLine: true, className: 'qpyodide-editor-highlight-line' },
          })),
        )
      } else {
        console.warn(`Invalid "editor-code-line-numbers" value in code cell ${options.label}: ${lineNumbers}`)
      }
    }

    const runSelection = () => {
      const model = editor.getModel()
      const selected = model.getValueInRange(editor.getSelection())
      if (selected) {
        onRunSelection(selected)
        return
      }
      // Nothing selected: run the current line and move to the next one,
      // adding a line at the end so there is always somewhere to go.
      const position = editor.getPosition()
      const next = new monaco.Position(position.lineNumber + 1, 1)
      if (next.lineNumber > model.getLineCount()) {
        editor.executeEdits('qpyodide-add-line', [{
          range: new monaco.Range(next.lineNumber, 1, next.lineNumber, 1),
          text: '\n',
          forceMoveMarkers: true,
        }])
      }
      onRunSelection(model.getLineContent(position.lineNumber))
      editor.setPosition(next)
    }

    // Commands are registered on focus: since Monaco 0.32 a command added to
    // one editor otherwise fires in whichever editor was created last.
    // https://github.com/microsoft/monaco-editor/issues/2947
    editor.onDidFocusEditorText(() => {
      editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => {
        // The list of suggestions would cover the output.
        editor.trigger('keyboard', 'hideSuggestWidget')
        onRunAll(editor.getValue())
      })
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, runSelection)
    })

    qpyodide.editors.add(editor)
    return editor
  }
})()
