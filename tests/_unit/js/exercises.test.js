import { describe, it, expect, beforeEach } from 'vitest'
import { loadBrowserScripts } from '../../_harness/load-globals.js'

const help = (exercise, kind, text, number = '') =>
  `<details class="qpyodide-help-source" data-exercise="${exercise}" data-kind="${kind}" data-number="${number}"><summary>x</summary><p>${text}</p></details>`

describe('exercises', () => {
  let ctx
  let cell

  const load = (bodyHtml) => {
    ctx = loadBrowserScripts(['qpyodide-exercises.js'], { bodyHtml })
    const { document } = ctx
    const element = document.createElement('div')
    element.innerHTML = '<div class="qpyodide-editor-toolbar-right-buttons"><button id="envir"></button><button id="reset" class="qpyodide-button-reset"></button></div><div class="qpyodide-editor"></div><div class="qpyodide-output"></div>'
    cell = { id: 3, label: 'ex01', element, editorArea: element.querySelector('.qpyodide-editor') }
    ctx.qpyodide.addHelp(cell)
  }

  const button = (kind) => cell.element.querySelector(`.qpyodide-button-${kind}`)
  const step = (name) => cell.element.querySelector(`.qpyodide-help button[aria-label="${name} hint"]`)
  // Each open part of the help: its title, then the text it shows.
  const shown = () => [...cell.element.querySelectorAll('.qpyodide-help > :not([hidden])')]
    .map((part) => [part.querySelector('.qpyodide-help-title span').textContent, ...[...part.querySelectorAll('p')]
      .filter((text) => !text.closest('[hidden]')).map((text) => text.textContent)])

  beforeEach(() => load([
    help('ex01', 'solution', 'the answer'),
    help('ex01', 'hint', 'second', 2),
    help('ex01', 'hint', 'first', 1),
    help('ex02', 'hint', 'of another exercise'),
  ].join('')))

  it('takes what belongs to the exercise out of the page', () => {
    expect([...ctx.document.querySelectorAll('.qpyodide-help-source')].map((source) => source.dataset.exercise)).toEqual(['ex02'])
    expect(shown()).toEqual([])
  })

  it('puts the buttons before Reset and the help under the code', () => {
    const toolbar = cell.element.querySelector('.qpyodide-editor-toolbar-right-buttons')
    expect([...toolbar.children].map((each) => each.textContent.trim() || each.id)).toEqual(['envir', 'Hint', 'Solution', 'reset'])
    expect(cell.editorArea.nextElementSibling.className).toBe('qpyodide-help')
  })

  // In revealjs every <section> is a slide.
  it('adds no sections', () => {
    expect(cell.element.querySelector('section')).toBe(null)
  })

  it('shows and hides the hints with one button', () => {
    const hint = button('hint')
    const press = () => { hint.click(); return [hint.textContent.trim(), hint.getAttribute('aria-expanded')] }
    expect(hint.getAttribute('aria-expanded')).toBe('false')
    expect(press()).toEqual(['Hide hint', 'true'])
    expect(shown()).toEqual([['Hint 1 of 2', 'first']])
    expect(press(), 'without having seen the next one').toEqual(['Hint', 'false'])
    expect(shown()).toEqual([])
  })

  it('goes from hint to hint and back, one at a time', () => {
    button('hint').click()
    const ends = () => ['Previous', 'Next'].map((name) => step(name).getAttribute('aria-disabled'))
    expect(ends()).toEqual(['true', 'false'])
    step('Next').click()
    expect(shown()).toEqual([['Hint 2 of 2', 'second']])
    expect(cell.element.querySelector('[role="group"]').getAttribute('aria-label')).toBe('Hint 2 of 2')
    expect(ends()).toEqual(['false', 'true'])
    step('Next').click()
    expect(shown(), 'there is no third').toEqual([['Hint 2 of 2', 'second']])
    button('hint').click()
    button('hint').click()
    expect(shown(), 'opens where the reader left off').toEqual([['Hint 2 of 2', 'second']])
    step('Previous').click()
    expect(shown()).toEqual([['Hint 1 of 2', 'first']])
  })

  it('shows the solution apart from the hints', () => {
    button('solution').click()
    expect(shown()).toEqual([['Solution', 'the answer']])
    expect(button('solution').textContent.trim()).toBe('Hide solution')
    button('hint').click()
    expect(shown()).toEqual([['Hint 1 of 2', 'first'], ['Solution', 'the answer']])
    button('solution').click()
    expect(shown()).toEqual([['Hint 1 of 2', 'first']])
    expect(button('solution').textContent.trim()).toBe('Solution')
  })

  it('does not number a hint that is alone', () => {
    load(help('ex01', 'hint', 'only'))
    expect(button('solution')).toBe(null)
    button('hint').click()
    expect(shown()).toEqual([['Hint', 'only']])
    expect(step('Next'), 'and has nowhere to go').toBe(null)
  })

  it('leaves an exercise without help as it is', () => {
    load(help('ex02', 'hint', 'of another exercise'))
    expect(cell.element.querySelector('.qpyodide-help')).toBe(null)
    expect(cell.element.querySelectorAll('button')).toHaveLength(2)
  })

  describe('checking the answer', () => {
    let runs
    const check = () => cell.element.querySelector('.qpyodide-button-check')
    const verdict = () => cell.element.querySelector('.qpyodide-verdict')

    const loadCheck = (solution, checks, mistakes) => {
      ctx = loadBrowserScripts(['qpyodide-exercises.js'])
      const element = ctx.document.createElement('div')
      element.innerHTML = '<div><button id="run"></button><span id="number"></span></div><div class="qpyodide-output"></div>'
      runs = []
      cell = {
        id: 3, solution, checks, mistakes, element, code: 'total',
        runButton: element.querySelector('#run'),
        output: element.querySelector('.qpyodide-output'),
        run: (...args) => runs.push(args),
      }
      ctx.qpyodide.addCheck(cell)
    }

    it('has a button next to Run that runs the code against the solution', () => {
      loadCheck('6')
      expect(cell.runButton.nextElementSibling).toBe(check())
      expect(check()).toBe(cell.checkButton)
      expect(check().textContent).toBe('Check')
      check().click()
      expect(runs).toEqual([['total', { check: true }]])
    })

    it('says how it went under the output', () => {
      loadCheck('6')
      expect(cell.output.nextElementSibling).toBe(verdict())
      expect(verdict().hidden).toBe(true)
      const say = (result) => { cell.showVerdict(result); return [verdict().hidden, verdict().dataset.verdict, verdict().textContent] }
      expect(say({ correct: true, message: '' })).toEqual([false, 'correct', 'Correct!'])
      expect(say({ correct: false, message: "Your code doesn't define `a<b>`." })).toEqual([false, 'wrong', "Not yet. Your code doesn't define a<b>."])
      expect(verdict().querySelector('code').textContent, 'code looks like code').toBe('a<b>')
      expect(say({ correct: null, message: 'No idea.' })).toEqual([false, 'unknown', 'No idea.'])
      expect(say(null)[0]).toBe(true)
    })

    it('has the words of the author for a common mistake', () => {
      loadCheck('6', undefined, [{ code: '1', message: 'One.' }, { code: '2', message: 'Use <strong>both</strong> <code>a&lt;b&gt;</code>.' }])
      cell.showVerdict({ correct: false, message: "Your answer doesn't match the solution.", mistake: 1 })
      expect([verdict().dataset.verdict, verdict().textContent]).toEqual(['wrong', 'Not yet. Use both a<b>.'])
      expect(verdict().querySelector('p > strong + strong').textContent).toBe('both')
    })

    it('tells the author, not the reader, when the solution fails', () => {
      loadCheck('1 / 0')
      const warnings = []
      ctx.window.console.warn = (...args) => warnings.push(args.join(' '))
      cell.showVerdict({ correct: null, message: 'No idea.', detail: 'ZeroDivisionError' })
      expect(verdict().textContent).toBe('No idea.')
      expect(warnings).toEqual([expect.stringContaining('ZeroDivisionError')])
    })

    it('is there for a check of the author too, but not without either', () => {
      loadCheck(undefined, 'result == 6')
      expect(check()).not.toBe(null)
      loadCheck(undefined)
      expect([check(), verdict()]).toEqual([null, null])
    })
  })
})
