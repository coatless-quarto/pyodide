import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, cellOutput, cellStatus, HEAVY_TEST, HEAVY_CELL } from './helpers.js'

test.describe('rich output', () => {
  const fixture = useFixture('e2e-rich')

  test('IPython.display renders HTML and Markdown', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 1)
    await expect(cellOutput(page, 1).locator('.qpyodide-output-html #h')).toHaveText('hi')
    await expect(cellOutput(page, 1).locator('.qpyodide-output-markdown strong')).toHaveText('bold')
  })

  test('an altair chart renders', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 2)
    await expect(cellStatus(page, 2)).toHaveText(/^Done/)
    await expect(cellOutput(page, 2).locator('.vega-embed').locator('canvas, svg').first()).toBeVisible()
  })

  test('charts and tables use the width of the output', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 2)
    await runCell(page, 6)
    const chart = cellOutput(page, 2).locator('.vega-embed :is(canvas, svg)').first()
    await expect(chart).toBeVisible()
    const width = async (locator) => (await locator.boundingBox()).width
    expect(await width(chart), 'two bars used to be 40 px wide').toBeGreaterThan(500)
    const overflow = (id) => cellOutput(page, id).locator('.qpyodide-output-html').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(await overflow(2)).toBeLessThanOrEqual(0)
    expect(await overflow(6), 'all eight columns of the penguins data').toBeLessThanOrEqual(0)

    await page.setViewportSize({ width: 390, height: 800 })
    await expect.poll(() => width(chart)).toBeLessThan(340)
    expect(await overflow(2)).toBeLessThanOrEqual(0)
  })

  test('altair chart.show() renders the chart', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 4)
    await expect(cellStatus(page, 4)).toHaveText(/^Done/)
    await expect(cellOutput(page, 4).locator('.vega-embed').locator('canvas, svg').first()).toBeVisible()
    await expect(cellOutput(page, 4)).toContainText('after show')
  })

  test('a plotly chart renders', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 3, { timeout: HEAVY_CELL })
    await expect(cellStatus(page, 3)).toHaveText(/^Done/, { timeout: HEAVY_CELL })
    await expect(cellOutput(page, 3).locator('.plotly-graph-div .main-svg').first()).toBeVisible()
  })

  test('bokeh show() renders the plot', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 5, { timeout: HEAVY_CELL })
    await expect(cellStatus(page, 5)).toHaveText(/^Done/, { timeout: HEAVY_CELL })
    await expect(cellOutput(page, 5).locator('canvas').first()).toBeVisible()
    await expect(cellOutput(page, 5)).toContainText('after show')
  })

  test('a data frame opens from the list of variables', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    for (const id of [6, 7]) await runCell(page, id)
    await page.getByRole('button', { name: 'View variables' }).click()
    await page.getByRole('button', { name: 'View birds' }).click()
    const table = page.getByRole('dialog', { name: 'birds DataFrame, 250 rows × 1 column' })
    await expect(table.getByRole('row')).toHaveCount(101)
    await expect(table.getByRole('button', { name: 'Back to all variables' })).toBeFocused()
    const sort = table.getByRole('button', { name: 'Sort by number' })
    for (const first of [/^\s*0\s*0\s*$/, /^\s*249\s*249\s*$/, /^\s*0\s*0\s*$/]) {
      await sort.click()
      await expect(table.getByRole('row').nth(1)).toHaveText(first)
    }
    await table.getByRole('button', { name: 'Next rows' }).click()
    await expect(table).toContainText('Rows 101 to 200 of 250')
    await expect(table.getByRole('row').nth(1)).toHaveText(/^\s*100\s*100\s*$/)
    await table.getByRole('row').nth(1).getByRole('cell').first().click()
    await expect(table.getByRole('button', { name: 'Copy code' })).toHaveAttribute('title', /birds\.loc\[100, "number"\]/)

    // A dictionary has more to open.
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'View nest' }).click()
    await page.getByRole('dialog', { name: 'nest dict, 2 items' }).getByRole('button', { name: "View 'birds'" }).click()
    await expect(page.getByRole('dialog', { name: 'nest["birds"] DataFrame, 250 rows × 1 column' }).getByRole('row')).toHaveCount(101)
    await page.getByRole('button', { name: 'Back to nest' }).click()
    await page.getByRole('button', { name: "View 'eggs'" }).click()
    await expect(page.getByRole('dialog', { name: 'nest["eggs"] list, 3 items' }).getByRole('row')).toHaveText([/Name/, /\[0\]\s*int\s*1/, /\[1\]/, /\[2\]/])
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'View birds' }).click()

    // As "Run all cells" may still be doing.
    await page.evaluate(() => { globalThis.qpyodide.page.cells.find((cell) => cell.id === 8).run() })
    const shorter = page.getByRole('dialog', { name: 'birds DataFrame, 2 rows × 1 column' })
    await expect(shorter.getByRole('row')).toHaveText([/number\s*int64/, /248\s*248/, /249\s*249/])
    const link = page.getByRole('dialog', { name: 'Python variables' }).getByRole('button', { name: 'View birds' })
    await page.keyboard.press('Escape')
    await expect(link).toBeFocused()
    // Also after a click on a part that has no use for the focus.
    await link.click()
    await shorter.getByRole('heading').click()
    await page.keyboard.press('Escape')
    await expect(link).toBeVisible()
  })
})
