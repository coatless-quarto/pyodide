import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, HEAVY_TEST, HEAVY_CELL } from './helpers.js'

const cellAt = (page, number) => page.locator('.qpyodide-interactive-area').nth(number - 1)

test.describe('help on a page', () => {
  const fixture = useFixture('e2e-help')

  test('folds what is long, and is one line next to other results', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.goto(fixture.url)
    await waitReady(page)

    await runCell(page, 1, { timeout: HEAVY_CELL })
    const only = cellAt(page, 1)
    await expect(only.locator('.qpyodide-doc')).toContainText('Compute the arithmetic mean along the specified axis.')
    await expect(only.locator('.qpyodide-doc pre').first()).toContainText('mean(a, axis=None')
    await expect(only.locator('dt', { hasText: 'axis' })).toBeVisible()
    await expect(only.getByText('>>> import numpy as np')).toBeHidden()
    await only.locator('summary', { hasText: 'Examples' }).click()
    await expect(only.getByText('>>> import numpy as np')).toBeVisible()

    await runCell(page, 2)
    const both = cellAt(page, 2)
    await expect(both.locator('.qpyodide-output')).toContainText('2')
    await expect(both.locator('.qpyodide-doc')).toBeHidden()
    await both.getByRole('button', { name: 'Show help' }).click()
    await expect(both.locator('.qpyodide-doc')).toContainText('Return the number of items in a container.')

    await runCell(page, 3)
    const own = cellAt(page, 3)
    await expect(own.locator('.qpyodide-doc pre').first()).toHaveText('double(x: int) -> int')
    await expect(own.locator('.qpyodide-doc')).toContainText('What to multiply.')
  })
})

test.describe('help on slides', () => {
  const fixture = useFixture('e2e-help-revealjs')

  const show = async (page, number) => {
    await page.evaluate((index) => globalThis.Reveal.slide(index), number)
    await runCell(page, number, { timeout: HEAVY_CELL })
    // Slides move in.
    await page.waitForTimeout(900)
    return cellAt(page, number)
  }
  const where = (page) => page.evaluate(() => [globalThis.Reveal.getIndices().h, globalThis.Reveal.isOverview()])

  test('opens in a window next to a plot, and only that closes', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.setViewportSize({ width: 1050, height: 700 })
    await page.goto(fixture.url)
    await waitReady(page)
    const cell = await show(page, 1)
    const plot = await cell.locator('.qpyodide-figure img').boundingBox()
    expect(plot.width).toBeGreaterThan(450)
    expect(plot.y + plot.height).toBeLessThanOrEqual(700)

    const button = cell.getByRole('button', { name: 'Show help' })
    await button.click()
    const window = page.getByRole('dialog', { name: 'mean' })
    await expect(window.getByRole('tab', { name: 'Overview' })).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(window.getByRole('tab', { name: 'Parameters' })).toHaveAttribute('aria-selected', 'true')
    await expect(window.getByRole('tabpanel')).toContainText('Array containing numbers whose mean is desired')
    await page.keyboard.press('Escape')
    await expect(window).toHaveCount(0)
    await expect(button).toBeFocused()
    expect(await where(page)).toEqual([1, false])
  })

  test('opens in the cell by itself, as large as the code, with tabs of one height', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.setViewportSize({ width: 1050, height: 700 })
    await page.goto(fixture.url)
    await waitReady(page)
    const cell = await show(page, 2)
    const size = (part) => part.evaluate((node) => parseFloat(getComputedStyle(node).fontSize))
    expect(await size(cell.locator('.qpyodide-doc p').first())).toBe(await size(cell.locator('.view-line').first()))

    const heights = []
    for (const tab of await cell.getByRole('tab').all()) {
      await tab.click()
      heights.push(await cell.evaluate((node) => node.offsetHeight))
    }
    expect(heights.length).toBeGreaterThan(3)
    expect(new Set(heights).size).toBe(1)
    const line = await page.locator('.slides section.present p', { hasText: 'A line below' }).boundingBox()
    expect(line.y + line.height).toBeLessThanOrEqual(700)

    await page.keyboard.press('ArrowRight')
    await cell.getByRole('tabpanel').click()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    expect(await where(page)).toEqual([2, false])
  })

  test('fills the screen of a phone', async ({ browser }) => {
    test.setTimeout(HEAVY_TEST)
    const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true })
    const page = await phone.newPage()
    await page.goto(fixture.url)
    await waitReady(page)
    const cell = await show(page, 2)
    await expect(cell.locator('.qpyodide-doc')).toHaveCount(0)
    await cell.getByRole('button', { name: 'Show help' }).click()
    const window = page.getByRole('dialog')
    const box = await window.boundingBox()
    expect(box.width).toBeGreaterThanOrEqual(390)
    expect(box.height).toBeGreaterThan(600)
    await window.getByRole('button', { name: 'Close' }).click()
    await expect(window).toHaveCount(0)
    await phone.close()
  })
})
