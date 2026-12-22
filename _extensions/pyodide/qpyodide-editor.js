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

  let monacoPromise = null

  /** Load Monaco through its AMD loader, once. */
  qpyodide.loadMonaco = function loadMonaco() {
    if (!monacoPromise) {
      monacoPromise = new Promise((resolve, reject) => {
        require(['vs/editor/editor.main'], () => resolve(globalThis.monaco), reject)
      })
    }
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
      readOnly: options['read-only'] === 'true',
      quickSuggestions: options['editor-quick-suggestions'] === 'true',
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
      editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => onRunAll(editor.getValue()))
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, runSelection)
    })

    qpyodide.editors.add(editor)
    return editor
  }
})()
