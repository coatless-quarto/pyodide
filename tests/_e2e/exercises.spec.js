import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, cellOutput } from './helpers.js'

const write = (page, id, code) => page.evaluate(async ([number, text]) => {
  const cell = globalThis.qpyodide.page.cells.find((each) => each.id === number)
  const editor = await cell.ensureEditor()
  editor.setValue(text)
}, [id, code])

test.describe('exercises', () => {
  const fixture = useFixture('e2e-exercise')

  test('hints come one at a time and the solution on request', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    const cell = page.locator('#qpyodide-interactive-area-1')
    const help = cell.locator('.qpyodide-help > :visible')
    await expect(page.locator('.qpyodide-help-source')).toHaveCount(0)
    await expect(help).toHaveCount(0)
    await cell.getByRole('button', { name: 'Hint' }).click()
    await expect(help).toHaveText([/Hint 1 of 2.*Which function adds up a list\?/s])
    await expect(help.locator('strong')).toHaveText('function')
    await cell.getByRole('button', { name: 'Next hint' }).click()
    await expect(help.locator('.qpyodide-help-body:visible')).toHaveText(['total = sum(...)'])
    await cell.getByRole('button', { name: 'Solution' }).click()
    await expect(help.last()).toContainText('total = sum([1, 2, 3])')
    await cell.getByRole('button', { name: 'Close the solution' }).click()
    await expect(help).toHaveText([/Hint 2 of 2/])

    await page.setViewportSize({ width: 375, height: 700 })
    const card = await cell.boundingBox()
    const more = cell.getByRole('button', { name: 'More' })
    const [first, last] = [await cell.locator('.qpyodide-button-run').boundingBox(), await more.boundingBox()]
    expect(last.x + last.width, 'every button fits on a phone').toBeLessThanOrEqual(card.x + card.width)
    expect(Math.abs(first.y - last.y), 'on one line').toBeLessThan(first.height / 2)
    await more.click()
    await page.getByRole('menuitem', { name: 'Hint' }).click()
    await expect(help).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 720 })

    await waitReady(page)
    const tag = cell.getByRole('button', { name: 'Environment ex01' })
    const variables = cell.getByRole('group', { name: 'Variables in ex01' })
    await tag.click()
    await expect(variables).toContainText('No variables yet. Run code that creates some.')
    await runCell(page, 1)
    await expect(variables.locator('tbody tr')).toHaveText(['totalint0'])
    await tag.click()
    await expect(variables).toBeHidden()
    await runCell(page, 2)
    await expect(cellOutput(page, 2)).toHaveText('2')
  })

  test('lines that run one by one build on each other, until Run starts over', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await write(page, 1, 'numbers = [1, 2]\nnumbers.append(3)\nsum(numbers)')
    await page.locator('#qpyodide-interactive-area-1 .monaco-editor .view-line').first().click()
    for (let line = 1; line <= 3; line += 1) {
      await page.keyboard.press('ControlOrMeta+Enter')
      await expect(page.locator('#qpyodide-interactive-area-1 .qpyodide-run-number')).toHaveText(`Run [${line}]`)
      await expect(page.locator('#qpyodide-button-run-1')).toBeEnabled()
    }
    await expect(cellOutput(page, 1)).toHaveText('6')
    await write(page, 1, 'numbers')
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toContainText("name 'numbers' is not defined")
  })
})

test.describe('checking answers', () => {
  const fixture = useFixture('e2e-exercise')

  test('says whether the answer matches the solution', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const cell = page.locator('#qpyodide-interactive-area-1')
    const check = cell.getByRole('button', { name: 'Check' })
    const verdict = cell.getByRole('status')
    await check.click()
    await expect(verdict).toHaveText("Not yet. Your code doesn't show an answer. Put it on the last line.")

    // A leftover of the solution's own names must not trip it up.
    await write(page, 1, 'sum = 1\nsum')
    await check.click()
    await expect(verdict).toHaveText("Not yet. Your answer doesn't match the solution.")
    await write(page, 1, 'total = 3 - 3\ntotal')
    await check.click()
    await expect(verdict).toHaveText('Not yet. That is nothing: start with [1, 2, 3].')
    await expect(verdict.locator('strong').last()).toHaveText('nothing')
    await write(page, 1, 'print("adding")\n1 + sum([5])')
    await check.click()
    await expect(verdict).toHaveText('Correct!')
    await expect(cellOutput(page, 1)).toHaveText(/^adding\s*6$/)

    await write(page, 1, 'oops')
    await check.click()
    await expect(cellOutput(page, 1)).toContainText("name 'oops' is not defined")
    await expect(verdict).toBeHidden()

    // The solution of this one is text with code in two pieces.
    const other = page.locator('#qpyodide-interactive-area-4')
    await other.getByRole('button', { name: 'Check' }).click()
    await expect(other.getByRole('status')).toHaveText("Not yet. Your answer doesn't match the solution.")
    await write(page, 4, 'def one(): return 3 - 2\none()')
    await runCell(page, 4)
    await expect(other.getByRole('status'), 'Run alone says nothing').toBeHidden()
    await other.getByRole('button', { name: 'Check' }).click()
    await expect(other.getByRole('status')).toHaveText('Correct!')

    // One has no solution, the other turned checks off.
    for (const id of [2, 5]) {
      await expect(page.locator(`#qpyodide-interactive-area-${id}`).getByRole('button', { name: 'Check' })).toHaveCount(0)
    }
  })
})

test.describe('checks by the author', () => {
  const fixture = useFixture('e2e-exercise')

  test("the author's code tries a function that the reader never calls", async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const cell = page.locator('#qpyodide-interactive-area-6')
    const check = cell.getByRole('button', { name: 'Check' })
    await check.click()
    await expect(cell.getByRole('status')).toHaveText('Not yet. Try double(2).')
    await write(page, 6, 'double = lambda x: x + x')
    await check.click()
    await expect(cell.getByRole('status')).toHaveText('Correct! Twice as much.')
    await write(page, 6, 'def double(x): return x / 0')
    await check.click()
    await expect(cell.getByRole('status')).toHaveText(/^Not yet\. .* ZeroDivisionError: division by zero\.$/)
  })
})

test.describe('variables of exercises', () => {
  const fixture = useFixture('e2e-exercise')

  test('every run starts from what other cells have defined', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await write(page, 2, 'prices = [3]')
    await runCell(page, 2)
    await write(page, 1, 'prices.append(5)\nprices')
    for (let i = 0; i < 2; i += 1) {
      await runCell(page, 1)
      await expect(cellOutput(page, 1)).toHaveText('[3, 5]')
    }
    await write(page, 2, 'prices')
    await runCell(page, 2)
    await expect(cellOutput(page, 2)).toHaveText('[3]')
  })
})

test.describe('exercises with a setup', () => {
  const fixture = useFixture('e2e-exercise')

  test('start from it on every run and check', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const cell = page.locator('#qpyodide-interactive-area-7')
    const tag = cell.getByRole('button', { name: 'Environment ex05' })
    const variables = cell.getByRole('group', { name: 'Variables in ex05' })
    await tag.click()
    await expect(variables).toContainText('No variables yet. Some are ready for you once you run the code.')
    for (let i = 0; i < 2; i += 1) {
      await runCell(page, 7)
      await expect(cellOutput(page, 7)).toHaveText('8')
    }
    const check = cell.getByRole('button', { name: 'Check' })
    await check.click()
    await expect(cell.getByRole('status')).toHaveText("Not yet. Your answer doesn't match the solution.")
    await write(page, 7, 'prices = [4, 5]\ntotal()')
    await check.click()
    await expect(cell.getByRole('status')).toHaveText('Correct!')
    await expect(variables.locator('tbody tr')).toContainText(['prices', 'total'])
  })
})

test.describe('exercises that build on others', () => {
  const fixture = useFixture('e2e-exercise')

  test('start from the solution, whatever the reader has done there', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await write(page, 7, 'prices = []')
    await runCell(page, 7)
    await runCell(page, 8)
    await expect(cellOutput(page, 8)).toHaveText('[3, 6]')
  })
})

test.describe('exercises on slides', () => {
  const fixture = useFixture('e2e-exercise-revealjs')

  test('help opens inside the slide', async ({ page }) => {
    await page.goto(`${fixture.url}#/1`)
    const cell = page.locator('#qpyodide-interactive-area-1')
    await cell.getByRole('button', { name: 'Hint' }).click()
    await expect(cell.getByRole('group', { name: 'Hint 1 of 2' })).toBeVisible()
    await cell.getByRole('button', { name: 'Solution' }).click()
    await expect(cell.getByRole('group', { name: 'Solution' })).toContainText('total = sum([1, 2])')
    expect(await page.evaluate(() => globalThis.Reveal.getTotalSlides())).toBe(3)
    expect(await page.locator('.qpyodide-icon').evaluateAll((icons) => icons.filter((icon) => !getComputedStyle(icon).maskImage.startsWith('url')).map((icon) => icon.dataset.icon)), 'every icon has a shape').toEqual([])

    await cell.getByRole('button', { name: 'Environment ex01' }).click()
    await cell.getByRole('group', { name: 'Variables in ex01' }).locator('.qpyodide-variables-list').focus()
    await page.keyboard.press('ArrowRight')
    expect(await page.evaluate(() => globalThis.Reveal.getIndices().h), 'the key scrolls the list').toBe(1)
  })
})
