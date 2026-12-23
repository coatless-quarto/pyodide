import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, cellOutput } from './helpers.js'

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
    await cell.getByRole('button', { name: 'Hide solution' }).click()
    await expect(help).toHaveText([/Hint 2 of 2/])

    await page.setViewportSize({ width: 375, height: 700 })
    const card = await cell.boundingBox()
    const copy = await cell.getByRole('button', { name: 'Copy code' }).first().boundingBox()
    expect(copy.x + copy.width, 'every button fits on a phone').toBeLessThanOrEqual(card.x + card.width)
    await page.setViewportSize({ width: 1280, height: 720 })

    await waitReady(page)
    await runCell(page, 1)
    await page.getByRole('button', { name: 'View variables' }).click()
    await expect(page.getByRole('region', { name: 'Python variables' }).locator('tbody tr')).toHaveText(['ex01', 'totalint0'])
    await runCell(page, 2)
    await expect(cellOutput(page, 2)).toHaveText('2')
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
  })
})
