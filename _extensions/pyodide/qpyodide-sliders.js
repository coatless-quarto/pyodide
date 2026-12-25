// quarto-pyodide sliders: readers change a number in the code of a cell by dragging.
// The code is all there is to a slider. It looks for its number there, and writes it
// back there, so readers can go on editing everything.
(function () {
  const qpyodide = (globalThis.qpyodide = globalThis.qpyodide || {})

  // Text and comments, which can say `bins = 20` without setting anything
  const ASIDE = /("""|''')[\s\S]*?(?:\1|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|#.*/g
  const NUMBER = '-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?'

  /** The first number that the code gives to `name`, and where it is; null if there is none. */
  qpyodide.findNumber = function findNumber(code, name) {
    const text = code.replace(ASIDE, (aside) => ' '.repeat(aside.length))
    const match = new RegExp(`(?:^|[^\\w.])${name}\\s*=\\s*(${NUMBER})(?![\\w.])`).exec(text)
    if (!match) return null
    const end = match.index + match[0].length
    return { start: end - match[1].length, end, value: Number(match[1]) }
  }

  /** How far a slider goes at a time: a round number, about a hundredth of the way. */
  qpyodide.stepFor = function stepFor({ min, max, step }) {
    if (step) return step
    if (Number.isInteger(min) && Number.isInteger(max)) return 1
    const least = (max - min) / 100
    const power = Math.floor(Math.log10(least))
    const digit = [1, 2, 5, 10].find((each) => each >= Number((least / 10 ** power).toPrecision(6)))
    return Number(`${digit}e${power}`)
  }

  /** The sliders of a cell, in the order of its options. */
  qpyodide.addSliders = function addSliders(cell, sliders) {
    const root = document.createElement('div')
    root.className = 'qpyodide-sliders'
    // Dragging one on a phone would turn the slide.
    root.dataset.preventSwipe = ''

    const rows = sliders.map((slider, n) => {
      const { name, min, max } = slider
      const step = qpyodide.stepFor(slider)
      const places = Math.max(...[min, step].map((number) => (String(number).split('.')[1] ?? '').length))
      const row = document.createElement('div')
      row.className = 'qpyodide-slider'
      const input = Object.assign(document.createElement('input'), {
        type: 'range', id: `qpyodide-slider-${cell.id}-${n + 1}`, min, max, step,
      })
      const label = Object.assign(document.createElement('label'), { htmlFor: input.id, textContent: name })
      // Screen readers get the value from the slider itself.
      const value = document.createElement('output')
      value.setAttribute('aria-hidden', 'true')
      // Room for any of its numbers, so the slider doesn't move under the pointer
      value.style.minWidth = `${Math.max(...[min, max].map((number) => number.toFixed(places).length))}ch`
      const note = Object.assign(document.createElement('p'), { className: 'qpyodide-slider-note', hidden: true })
      const code = document.createElement('code')
      code.textContent = `${name} =`
      note.append('The slider needs ', code, ' and a number in the code.')

      let moving = false
      input.addEventListener('input', () => {
        const place = qpyodide.findNumber(cell.code, name)
        if (!place) return
        // Undo takes back all of a drag at once.
        if (!moving) cell.markStep()
        moving = true
        cell.replacePart(place, Number(input.value).toFixed(places))
        cell.slide()
      })
      input.addEventListener('change', () => {
        moving = false
        cell.markStep()
      })
      row.append(label, input, value)
      root.append(row, note)

      return function show(code) {
        const place = qpyodide.findNumber(code, name)
        input.disabled = !place
        note.hidden = Boolean(place)
        value.textContent = place ? code.slice(place.start, place.end) : ''
        if (place) input.value = place.value
      }
    })

    return { root, show: (code) => rows.forEach((show) => show(code)) }
  }
})()
