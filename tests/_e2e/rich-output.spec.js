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
})
