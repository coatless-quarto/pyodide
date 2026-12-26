import { test, expect } from '@playwright/test'
import {
  useFixture, waitReady, runCell, cellOutput, cellStatus, cellActivity, statusText, countFrames, frames, frameRate, idleFrameRate, cellCode,
} from './helpers.js'

// Cells in e2e-interaction.qmd
const BUSY = 2
const LOOP = 3
const SET_X = 4
const X_PLUS_1 = 5
const SETUP_VALUE = 6
const FLOOD = 7
const PLAIN = 8
const IMPORT_PACKAGE = 9
const INPUT = 10
const SLEEP = 11
const AWAIT = 12
const PANDAS = 13

const editorOf = (page, id) => page.locator(`#qpyodide-editor-${id} .monaco-editor`)

/** Run the input() cell and press Stop at its second question. */
async function stopWhileAsking(page) {
  await page.locator(`#qpyodide-button-run-${INPUT}`).click()
  await cellOutput(page, INPUT).getByLabel('Name?').fill('Ada')
  await page.keyboard.press('Enter')
  await expect(cellOutput(page, INPUT).getByLabel('Age?')).toBeFocused()
  await page.locator(`#qpyodide-button-stop-${INPUT}`).click()
  await expect(cellStatus(page, INPUT)).toHaveText('Stopped')
  await expect(cellOutput(page, INPUT).locator('form')).toHaveCount(0)
}

test.describe('plain page', () => {
  const fixture = useFixture('e2e-interaction')

  test('the page keeps animating during a 2 s busy cell', async ({ page }) => {
    await countFrames(page)
    await page.goto(fixture.url)
    await waitReady(page)
    await page.locator(`#qpyodide-interactive-area-${PLAIN}`).scrollIntoViewIfNeeded()
    await expect(editorOf(page, PLAIN)).toHaveCount(1)

    const idle = await idleFrameRate(page)
    const before = await frames(page)
    await page.locator(`#qpyodide-button-run-${BUSY}`).click()

    // Type into another cell while the busy cell runs.
    await editorOf(page, PLAIN).locator('.view-lines').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' + 40')
    await expect.poll(() => cellCode(page, PLAIN)).toBe('1 + 1 + 40')
    await expect(cellStatus(page, BUSY)).not.toHaveText(/^Done/)

    await expect(cellStatus(page, BUSY)).toHaveText(/^Done/)
    const after = await frames(page)
    expect(frameRate(before, after)).toBeGreaterThanOrEqual(idle / 2)
    await expect(cellOutput(page, BUSY)).toHaveText('busy done\n')
  })

  test('suggestions show while typing, and in full around a line of code @firefox', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, PLAIN)
    await editorOf(page, PLAIN).locator('.view-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.type(', suggest_a, suggest_b, suggest_c, sugg')
    const list = editorOf(page, PLAIN).locator('.suggest-widget.visible')
    await expect(list.locator('.monaco-list-row')).toHaveCount(3, { timeout: 10000 })
    // Where the list is, and which of its rows are on top there.
    const look = () => list.evaluate((each) => [Math.round(each.getBoundingClientRect().top), ...[...each.querySelectorAll('.monaco-list-row')].map((row) => {
      const { left, top, width, height } = row.getBoundingClientRect()
      return row.contains(document.elementFromPoint(left + width / 3, top + height / 2))
    })])
    await expect.poll(async () => {
      const before = await look()
      await page.waitForTimeout(300)
      const after = await look()
      return String(before) === String(after) && after.slice(1)
    }, { message: 'every row is in sight', timeout: 10000 }).toEqual([true, true, true])

    // The keys do what they do without the list, unless a suggestion adds to the word.
    const lastLine = () => editorOf(page, PLAIN).evaluate((node) => globalThis.monaco.editor.getEditors()
      .find((editor) => editor.getDomNode() === node).getValue().split('\n').at(-1))
    await page.keyboard.type('est_b')
    await expect(list).toBeVisible()
    await page.keyboard.press('Enter')
    await page.keyboard.type('sugg')
    await expect(list).toBeVisible({ timeout: 10000 })
    expect(await lastLine()).toBe('sugg')
    await page.keyboard.press('Shift+Enter')
    await expect(cellStatus(page, PLAIN)).toHaveText(/^Error/)
    await expect(list).toBeHidden({ timeout: 5000 })
    expect(await lastLine()).toBe('sugg')
  })

  test('a print flood keeps the page responsive and truncates', async ({ page }) => {
    await countFrames(page)
    await page.goto(fixture.url)
    await waitReady(page)
    const idle = await idleFrameRate(page)
    const before = await frames(page)
    await runCell(page, FLOOD)
    const after = await frames(page)
    expect(frameRate(before, after)).toBeGreaterThanOrEqual(idle / 2)
    await expect(cellOutput(page, FLOOD).locator('.qpyodide-output-truncated')).toHaveText(/^Output truncated: \d+ more lines not shown\.$/)
    await expect(cellStatus(page, FLOOD)).toHaveText(/^Done/)
  })

  test('the variables window lists what cells define, also while they run', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const link = page.getByRole('button', { name: 'View variables' })
    const variables = page.getByRole('dialog', { name: 'Python variables' })
    const row = (name) => variables.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) })
    await link.click()
    // From the setup cell.
    await expect(row('s')).toHaveText('sint1')
    await expect(variables.getByRole('button', { name: 'Close' })).toBeFocused()
    // As "Run all cells" may still be doing.
    await page.evaluate((id) => { globalThis.qpyodide.page.cells.find((cell) => cell.id === id).run() }, SET_X)
    await expect(row('x')).toHaveText('xint41')
    await expect(row('x')).toHaveClass('qpyodide-changed')
    await expect(row('s')).not.toHaveClass('qpyodide-changed')
    await page.keyboard.press('Escape')
    await expect(variables).toHaveCount(0)
    await expect(link).toBeFocused()

    await page.locator(`#qpyodide-button-run-${LOOP}`).click()
    await expect(cellActivity(page, LOOP)).toContainText('Running')
    await link.click()
    await expect(variables).toContainText('Waiting for the running cell.')
    await variables.getByRole('button', { name: 'Close' }).click()
    // Stop restarts Python here.
    await page.locator(`#qpyodide-button-stop-${LOOP}`).click()
    await link.click()
    await expect(variables).toContainText('Python is starting.')
    await expect(row('s')).toHaveText('sint1')
    await expect(row('x')).toHaveCount(0)
  })

  test('Stop restarts Python on a plain page', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(false)
    await runCell(page, SET_X)

    await page.locator(`#qpyodide-button-run-${LOOP}`).click()
    await expect(cellActivity(page, LOOP)).toHaveText('Running')
    const stop = page.locator(`#qpyodide-button-stop-${LOOP}`)
    await expect(stop).toHaveAttribute('title', 'Stop (restarts Python and clears variables)')
    await stop.click()
    await expect(cellStatus(page, LOOP)).toHaveText('Stopped')
    await expect(cellOutput(page, LOOP).locator('.qpyodide-output-notice'))
      .toHaveText('Stopped. Python was restarted, so variables from earlier cells were cleared. Setup cells were run again.')

    await runCell(page, SETUP_VALUE)
    await expect(cellOutput(page, SETUP_VALUE)).toHaveText('1')
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1).locator('.qpyodide-output-error')).toContainText('NameError')
    await expect(statusText(page)).toHaveText(/Ready/)
  })

  test('Stop on a queued cell removes it', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await page.locator(`#qpyodide-button-run-${BUSY}`).click()
    await page.locator(`#qpyodide-button-run-${PLAIN}`).click()
    await expect(cellActivity(page, PLAIN)).toHaveText('Queued next in line')
    await page.locator(`#qpyodide-button-stop-${PLAIN}`).click()
    await expect(cellStatus(page, PLAIN)).toHaveText('Not run')
    await expect(cellStatus(page, BUSY)).toHaveText(/^Done/)
    await expect(cellOutput(page, PLAIN)).toHaveText('')
  })

  test('dark mode switches the editor theme', async ({ page }) => {
    await page.goto(fixture.url)
    await expect(editorOf(page, BUSY)).toHaveCount(1)
    await expect(page.locator('.monaco-editor.vs-dark')).toHaveCount(0)
    await page.locator('.quarto-color-scheme-toggle').first().click()
    await expect(page.locator('body')).toHaveClass(/quarto-dark/)
    await expect(editorOf(page, BUSY)).toHaveClass(/vs-dark/)
  })

  test('output has the background of the code, whatever the color of the page', async ({ page }) => {
    await page.goto(fixture.url)
    await page.addStyleTag({ content: 'body { background-color: rgb(200, 150, 100) !important; }' })
    const cell = page.locator('.qpyodide-interactive-area').first()
    for (const theme of ['vs', 'vs-dark']) {
      await expect(cell.locator('.monaco-editor').first()).toHaveClass(new RegExp(`(^| )${theme}( |$)`))
      const [output, code] = await cell.evaluate((node) => [node, node.querySelector('.monaco-editor .margin')]
        .map((part) => getComputedStyle(part).backgroundColor.match(/[\d.]+/g).map(Number)))
      // Opaque, and at most a shade off
      expect(output, theme).toHaveLength(3)
      expect(Math.max(...output.map((value, index) => Math.abs(value - code[index]))), theme).toBeLessThan(2)
      await page.locator('.quarto-color-scheme-toggle').first().click()
    }
  })

  test('input() asks in the output and returns the answer', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await page.locator(`#qpyodide-button-run-${INPUT}`).click()
    const name = cellOutput(page, INPUT).getByLabel('Name?')
    await expect(name).toBeFocused()
    await expect(cellActivity(page, INPUT)).toHaveText('Waiting for your answer')
    // The question, its box and the button share a line.
    const middles = await cellOutput(page, INPUT).locator('label, input, button').evaluateAll((parts) =>
      parts.map((part) => part.getBoundingClientRect()).map((box) => (box.top + box.bottom) / 2))
    expect(middles).toHaveLength(3)
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(4)
    await page.locator(`#qpyodide-button-run-${PLAIN}`).click()
    await expect(cellActivity(page, PLAIN)).toHaveText('Queued next in line')
    await cellOutput(page, INPUT).getByLabel('Name?').fill('Ada')
    await page.keyboard.press('Enter')
    await cellOutput(page, INPUT).getByLabel('Age?').fill('36')
    await cellOutput(page, INPUT).getByRole('button', { name: 'Enter' }).click()
    await expect(cellStatus(page, INPUT)).toHaveText(/^Done/)
    await expect(cellOutput(page, INPUT)).toHaveText('Name? AdaAge? 36Ada is 36\n')
    // The questions line up with what the cell printed.
    const leftEdges = await cellOutput(page, INPUT).evaluate((output) =>
      [...output.children].map((line) => {
        const text = document.createRange()
        text.selectNodeContents(line)
        return Math.round(text.getBoundingClientRect().left)
      }))
    expect(new Set(leftEdges).size, `left edges: ${leftEdges}`).toBe(1)
    await expect(cellOutput(page, PLAIN)).toHaveText('2')
  })

  test('a question below the fold scrolls into view', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 320 })
    await page.goto(fixture.url)
    await waitReady(page)
    const run = page.locator(`#qpyodide-button-run-${INPUT}`)
    await run.scrollIntoViewIfNeeded()
    await expect(editorOf(page, INPUT)).toHaveCount(1)
    // Leave only the toolbar and the first lines of code on screen.
    await run.evaluate((button) => window.scrollBy(0, button.getBoundingClientRect().bottom - innerHeight + 60))
    await run.click()
    await expect(cellOutput(page, INPUT).getByRole('button', { name: 'Enter' })).toBeInViewport({ ratio: 1 })
  })

  test('the Python panel fits on a page without a table of contents', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    for (const width of [1280, 800]) {
      await page.setViewportSize({ width, height: 700 })
      const links = await page.locator('#quarto-margin-sidebar .qpyodide-panel li > a:not([hidden])').evaluateAll((all) =>
        all.map((link) => ({ lines: link.getClientRects().length, right: link.getBoundingClientRect().right })))
      expect(links.map(({ lines }) => lines), `lines per link at ${width}px`).toEqual([1, 1, 1, 1])
      expect(Math.max(...links.map(({ right }) => right))).toBeLessThanOrEqual(width)
    }
  })

  test('Stop ends a cell that is waiting for input', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await stopWhileAsking(page)
    await runCell(page, PLAIN)
    await expect(cellOutput(page, PLAIN)).toHaveText('2')
  })

  test('edits survive a reload until Reset', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    // Editors are created as their cells come near the screen.
    const cell = page.locator(`#qpyodide-editor-${PLAIN}`)
    await cell.scrollIntoViewIfNeeded()
    await editorOf(page, PLAIN).locator('.view-line').first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' + 40')
    await expect.poll(() => cellCode(page, PLAIN)).toBe('1 + 1 + 40')

    await page.reload()
    await expect(cellStatus(page, PLAIN)).toHaveText('Showing your saved edits')
    await cell.scrollIntoViewIfNeeded()
    await expect(editorOf(page, PLAIN)).toContainText('40')
    await runCell(page, PLAIN)
    await expect(cellOutput(page, PLAIN)).toHaveText('42')

    await page.locator(`#qpyodide-button-reset-${PLAIN}`).click()
    await page.reload()
    await cell.scrollIntoViewIfNeeded()
    await expect(editorOf(page, PLAIN)).toHaveCount(1)
    expect(await cellCode(page, PLAIN)).toBe('1 + 1')
  })

  test('history lists runs and downloads a .py file', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, PLAIN)
    await page.locator('#qpyodide-view-history').click()
    const dialog = page.locator('#qpyodide-history-dialog')
    await expect(dialog).toBeVisible()
    // The setup cell ran when Python started.
    await expect(dialog.locator('.qpyodide-run-number')).toHaveText(['Setup', 'Run [1]'])
    await expect(dialog.locator('.qpyodide-history-label')).toHaveText(['cell 1', 'cell 8'])
    await expect(dialog.locator('.qpyodide-cell-status')).toHaveText([/^Done in/, /^Done in/])
    const latest = dialog.locator('.qpyodide-history-run').last()
    await expect(latest.locator('pre')).toHaveText('1 + 1')
    // Coloured by the same tokenizer as the editors.
    await expect(latest.locator('.qpyodide-code-number')).toHaveText(['1', '1'])
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Download .py' }).click(),
    ])
    expect(download.suggestedFilename()).toMatch(/^python-history-.*\.py$/)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()

    // A run's name leads back to its cell.
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.locator('#qpyodide-view-history').click()
    await latest.getByRole('link', { name: 'cell 8' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.locator(`#qpyodide-interactive-area-${PLAIN}`)).toBeInViewport()
  })

  test.describe('clipboard', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

    test('copy puts the code on the clipboard', async ({ page }) => {
      await page.goto(fixture.url)
      const copy = page.locator(`#qpyodide-button-copy-${BUSY}`)
      await copy.click()
      await expect(copy.locator('[data-icon=check]')).toHaveCount(1)
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await cellCode(page, BUSY))
      await expect(copy.locator('[data-icon=copy]')).toHaveCount(1)
    })
  })
})

test.describe('a dark page with another extension that has its own editor', () => {
  const fixture = useFixture('e2e-shared-page')

  test('shows both editors, in the dark theme, and runs Python', async ({ page }) => {
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(fixture.url)
    await expect(page.locator('#other-editor .view-line')).toHaveText('x <- 1')
    await expect(editorOf(page, 1)).toHaveClass(/vs-dark/)
    await expect(page.locator('#other-editor .monaco-editor')).toHaveClass(/vs-dark/)
    await waitReady(page)
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toHaveText('2')
    await expect(cellOutput(page, 1).locator('pre, code').first()).toHaveCSS('color', 'rgb(238, 238, 238)')
    expect(errors).toEqual([])
  })
})

test.describe('the whole page', () => {
  const fixture = useFixture('e2e-run-all')
  const FIRST = 2
  const LAST = 5
  const pageStatus = (page, part) => page.locator(`#qpyodide-page-status .qpyodide-page-${part}`)
  const mark = (page, id) => page.locator(`#TOC a[href="#${id}"] .qpyodide-toc-mark`)

  test('Run all queues the cells, marks the sections and stops at an error', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await expect(pageStatus(page, 'headline')).toHaveText('Ready')
    await expect(mark(page, 'first')).toHaveAttribute('data-phase', 'idle')
    await page.locator('#qpyodide-run-all').click()

    await expect(pageStatus(page, 'headline')).toHaveText('Running wait-a-bit')
    await expect(pageStatus(page, 'detail')).toHaveText(', 3 waiting')
    await expect(cellActivity(page, LAST)).toHaveText('Queued behind 3 cells')
    await expect(mark(page, 'first')).toHaveAttribute('data-phase', 'running')
    await expect(mark(page, 'fourth')).toHaveAttribute('data-phase', 'queued')

    await expect(pageStatus(page, 'detail')).toHaveText('Stopped at an error in broken')
    await expect(cellOutput(page, FIRST)).toHaveText('one\n')
    await expect(cellStatus(page, LAST)).toHaveText('Not run')
    await expect(cellOutput(page, LAST)).toHaveText('')
    await expect(page.locator('.qpyodide-run-number')).toHaveText(['Run [1]', 'Run [2]', 'Run [3]', ''])
    await expect(mark(page, 'first')).toHaveAttribute('data-phase', 'done')
    await expect(mark(page, 'third')).toHaveAttribute('data-phase', 'error')
    await expect(mark(page, 'fourth')).toHaveAttribute('data-phase', 'idle')
  })

  test('the page-wide Stop ends the running cell and empties the queue', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const stop = page.locator('#qpyodide-stop-all')
    await expect(stop).toBeHidden()
    await page.locator('#qpyodide-run-all').click()
    await expect(cellActivity(page, FIRST)).toHaveText('Running')
    await stop.click()
    await expect(cellStatus(page, FIRST)).toHaveText('Stopped')
    await expect(cellStatus(page, LAST)).toHaveText('Not run')
    await expect(stop).toBeHidden()
    await expect(pageStatus(page, 'headline')).toHaveText('Ready')
  })

  test("the panel's links look like Quarto's own", async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const looks = (selector) => page.locator(selector).first().evaluate((node) => {
      const { fontFamily, fontWeight, color } = getComputedStyle(node)
      return { fontFamily, fontWeight, color }
    })
    expect(await looks('#quarto-margin-sidebar .qpyodide-panel h2')).toEqual(await looks('#toc-title'))
    expect(await looks('#qpyodide-run-all')).toEqual(await looks('#TOC a:not(.active)'))
  })

  test('a phone gets the same controls in a floating button', async ({ page }) => {
    await page.goto(fixture.url)
    const button = page.locator('#qpyodide-float summary')
    await expect(button).toBeHidden()
    await page.setViewportSize({ width: 390, height: 700 })
    await expect(button).toHaveText('Python is ready')
    await button.click()
    await page.locator('#qpyodide-run-all-float').click()
    await expect(page.locator('#qpyodide-float')).not.toHaveAttribute('open')
    await expect(cellOutput(page, FIRST)).toHaveText('one\n')
  })

  test('the output starts where the code does', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, FIRST)
    const lefts = await page.locator(`#qpyodide-interactive-area-${FIRST}`).evaluate((cell) => {
      const left = (node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return range.getBoundingClientRect().left
      }
      return [left(cell.querySelector('.view-line span span')), left(cell.querySelector('.qpyodide-output pre'))]
    })
    expect(Math.abs(lefts[0] - lefts[1]), `code and output start at ${lefts}`).toBeLessThan(2)
  })
})

test.describe('cross-origin isolated page', () => {
  const fixture = useFixture('e2e-interaction', { isolated: true })

  test('Stop interrupts in place on an isolated page', async ({ page }) => {
    await page.goto(fixture.url)
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(true)
    await waitReady(page)
    await runCell(page, SET_X)
    await page.locator(`#qpyodide-button-run-${LOOP}`).click()
    await expect(cellActivity(page, LOOP)).toHaveText('Running')
    const stop = page.locator(`#qpyodide-button-stop-${LOOP}`)
    await expect(stop).toHaveAttribute('title', 'Stop')
    await stop.click()
    await expect(cellStatus(page, LOOP)).toHaveText('Stopped')
    await expect(cellOutput(page, LOOP).locator('.qpyodide-output-error')).toHaveText('Execution interrupted.')
    await expect(cellOutput(page, LOOP).locator('.qpyodide-output-notice')).toHaveCount(0)
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')
  })

  // Python is paused then, and an interrupt that arrives meanwhile goes off in
  // the event loop's code instead of the cell's.
  test('Stop on an isolated page interrupts a cell that is sleeping or awaiting', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, SET_X)
    for (const cell of [SLEEP, AWAIT]) {
      await page.locator(`#qpyodide-button-run-${cell}`).click()
      await expect(cellOutput(page, cell)).toContainText('tick')
      await page.locator(`#qpyodide-button-stop-${cell}`).click()
      await expect(cellStatus(page, cell)).toHaveText('Stopped', { timeout: 5000 })
      await expect(cellOutput(page, cell).locator('.qpyodide-output-error')).toHaveText('Execution interrupted.')
    }
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')
  })

  test('Stop on an isolated page ends the wait for input and keeps variables', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, SET_X)
    await stopWhileAsking(page)
    await expect(cellOutput(page, INPUT).locator('.qpyodide-output-error')).toHaveText('Execution interrupted.')
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')
  })

  // Interrupted halfway, pandas can't be imported again until Python restarts.
  test('Stop on an isolated page lets an import finish, so that it works the next time', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, SET_X)
    await page.locator(`#qpyodide-button-run-${PANDAS}`).click()
    await expect(cellActivity(page, PANDAS)).toHaveText('Running')
    await page.locator(`#qpyodide-button-stop-${PANDAS}`).click()
    await expect(cellStatus(page, PANDAS)).toHaveText('Stopped')
    await runCell(page, PANDAS)
    await expect(cellOutput(page, PANDAS)).toHaveText('(2, 1)')
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')
  })

  test('Stop on an isolated page stops a cell that is still loading packages', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, SET_X)
    // Hold the download back, so that there is time to stop it.
    await page.route(/sympy.*\.whl/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      await route.continue().catch(() => {})
    })
    await page.locator(`#qpyodide-button-run-${IMPORT_PACKAGE}`).click()
    await expect(cellActivity(page, IMPORT_PACKAGE)).toHaveText('Installing sympy and 1 package it needs')
    await page.locator(`#qpyodide-button-stop-${IMPORT_PACKAGE}`).click()
    await expect(cellStatus(page, IMPORT_PACKAGE)).toHaveText('Stopped', { timeout: 1000 })
    await expect(cellOutput(page, IMPORT_PACKAGE).locator('.qpyodide-output-error')).toHaveText('Execution interrupted.')
    await expect(cellOutput(page, IMPORT_PACKAGE)).not.toContainText('sympy loaded')
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')
  })
})

test.describe('slow downloads', () => {
  const fixture = useFixture('e2e-interaction')

  /** Never answer the first request for a file, and take a moment over the second. */
  const holdFirst = async (page, file) => {
    let requests = 0
    await page.route(file, async (route) => {
      requests += 1
      if (requests === 1) return
      // Long enough to see what the page says in the meantime.
      if (requests === 2) await new Promise((resolve) => setTimeout(resolve, 1200))
      await route.continue().catch(() => {})
    })
    return () => requests
  }

  test('Python starts anyway', { tag: '@firefox' }, async ({ page }) => {
    const requests = await holdFirst(page, /pyodide\.asm\.wasm/)
    await page.goto(fixture.url)
    await expect(statusText(page)).toHaveText('Still loading Python. The connection seems slow.')
    await waitReady(page)
    expect(requests()).toBeGreaterThan(1)
    await runCell(page, SET_X)
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')
  })

  test('a cell gets its packages anyway', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const requests = await holdFirst(page, /sympy.*\.whl/)
    await page.locator(`#qpyodide-button-run-${IMPORT_PACKAGE}`).click()
    await expect(cellActivity(page, IMPORT_PACKAGE)).toHaveText('Still installing sympy. The connection seems slow')
    await expect(cellStatus(page, IMPORT_PACKAGE)).toHaveText(/^Done/)
    await expect(cellOutput(page, IMPORT_PACKAGE)).toContainText('sympy loaded')
    await expect(statusText(page)).toHaveText(/Ready/)
    expect(requests()).toBeGreaterThan(1)
  })
})

test.describe('environments', () => {
  const fixture = useFixture('e2e-environments')

  test('buttons stay inside narrow cells', async ({ page }) => {
    const CELL = 3
    await page.setViewportSize({ width: 1000, height: 800 })
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, CELL)
    await page.locator(`#qpyodide-editor-${CELL} .view-line`).last().click()
    await page.keyboard.type(' # changed')
    const reset = page.locator(`#qpyodide-button-reset-${CELL}`)
    await expect(reset).toHaveText('Reset')
    await expect(reset.locator('span')).toBeVisible()
    // As long as they get.
    await page.locator(`#qpyodide-interactive-area-${CELL}`).evaluate((cell) => {
      cell.querySelector('.qpyodide-run-number').lastChild.data = '[128]'
      cell.querySelector('.qpyodide-cell-status').lastChild.data = '1 min 12 s'
    })
    const header = () => page.locator(`#qpyodide-interactive-area-${CELL} .qpyodide-editor-toolbar`).evaluate((toolbar) => {
      const edge = toolbar.getBoundingClientRect().right
      const status = toolbar.querySelector('.qpyodide-cell-status')
      const time = document.createRange()
      time.selectNodeContents(status.lastChild)
      const [text, room] = [time.getBoundingClientRect(), status.getBoundingClientRect()]
      return {
        beyondTheEdge: [...toolbar.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().right > edge).map((button) => button.id),
        time: text.top >= room.bottom ? 'left out' : text.right <= room.right + 1 ? 'shown' : 'cut off',
        rows: new Set([...toolbar.querySelectorAll('button')].filter((button) => button.offsetWidth).map((button) => Math.round(button.getBoundingClientRect().bottom / 8))).size,
      }
    })
    expect(await header()).toEqual({ beyondTheEdge: [], time: 'shown', rows: 1 })
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      expect(await header(), `${width} pixels`).toEqual({ beyondTheEdge: [], time: 'left out', rows: 1 })
      await expect(reset.locator('span')).toBeHidden()
      await expect(page.getByRole('button', { name: 'Reset code' })).toBeVisible()
    }
  })

  test('cells keep their variables to those that name the same one', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    for (const id of [2, 3, 4, 5]) await runCell(page, id)
    await expect(cellOutput(page, 4)).toHaveText('11')
    await expect(cellOutput(page, 5)).toHaveText('(1, False)')
    await page.getByRole('button', { name: 'View variables' }).click()
    await expect(page.getByRole('dialog', { name: 'Python variables' }).locator('tbody tr')).toHaveText([
      'global', 'xint1', 'exercise-1', 'showfunction()', 'startint10', 'xint11',
    ])
  })

  test('a clean one knows nothing of the others', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 2)
    await runCell(page, 6)
    await expect(cellOutput(page, 6)).toContainText("NameError: name 'x' is not defined")
    const cell = page.locator('#qpyodide-interactive-area-6')
    await cell.getByRole('button', { name: 'Environment clean' }).click()
    const variables = cell.getByRole('group', { name: 'Variables in clean' })
    await expect(variables).toContainText('No variables yet.')
    await expect(variables).not.toContainText('Also available')
  })

  test('a cell shows what is in its environment', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await expect(page.locator('.qpyodide-button-envir')).toHaveText(['', '', ''])
    const variables = (id) => page.locator(`#qpyodide-interactive-area-${id}`).getByRole('group', { name: 'Variables in exercise-1' })
    for (const id of [3, 4]) await page.locator(`#qpyodide-interactive-area-${id}`).getByRole('button', { name: 'Environment exercise-1' }).click()
    await expect(variables(3)).toContainText('In exercise-1')
    await expect(variables(3).locator('tbody tr')).toHaveText(['startint10'])
    await expect(variables(3)).not.toContainText('Also available')
    await runCell(page, 2)
    await expect(variables(3)).toContainText('Also available: x')
    await runCell(page, 3)
    for (const id of [3, 4]) {
      await expect(variables(id).locator('tbody tr')).toHaveText(['showfunction()', 'startint10', 'xint11'])
      await expect(variables(id).locator('.qpyodide-changed')).toHaveCount(2)
      await expect(variables(id)).not.toContainText('Also available')
    }
  })
})
