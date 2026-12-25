import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, cellOutput, cellStatus, cellCode } from './helpers.js'

// Cells in e2e-sliders.qmd
const DOTS = 1
const SLOW = 2
const LOCKED = 3

const slider = (page, id, name) => page.locator(`#qpyodide-interactive-area-${id}`).getByRole('slider', { name })
const number = (page, id) => page.locator(`#qpyodide-interactive-area-${id} .qpyodide-run-number`)

test.describe('sliders', () => {
  const fixture = useFixture('e2e-sliders')

  test('dragging changes the number and runs the cell, over and over', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const input = slider(page, DOTS, 'n')
    const box = await input.boundingBox()
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.95, box.y + box.height / 2, { steps: 12 })
    await page.mouse.up()
    const n = Number(await input.inputValue())
    expect(n).toBeGreaterThan(15)
    expect(await cellCode(page, DOTS)).toBe(`n = ${n}\ngap = 0.5\nprint("." * n, gap)`)
    await expect(cellOutput(page, DOTS)).toHaveText(`${'.'.repeat(n)} 0.5`)
    await expect(number(page, DOTS)).toHaveText('Run [1]')
    expect(await page.evaluate(() => globalThis.qpyodide.history.runs.length)).toBe(1)

    // The keyboard works as well, and the slider keeps the focus.
    await slider(page, DOTS, 'gap').press('ArrowRight')
    await expect(cellOutput(page, DOTS)).toHaveText(`${'.'.repeat(n)} 0.75`)
    await expect(slider(page, DOTS, 'gap')).toBeFocused()
  })

  test('typing moves the slider, and Undo takes back a drag at once', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    const editor = page.locator(`#qpyodide-editor-${DOTS} .monaco-editor`)
    await editor.locator('.view-line').first().click()
    await page.keyboard.press('End')
    await page.keyboard.type('0')
    await expect(slider(page, DOTS, 'n')).toHaveValue('20')
    expect(await cellCode(page, DOTS)).toContain('n = 30\n')
    await slider(page, DOTS, 'n').evaluate((input) => {
      for (const value of ['9', '8', '7']) {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(await cellCode(page, DOTS)).toContain('n = 7\n')
    await editor.locator('.view-line').first().click()
    await page.keyboard.press('ControlOrMeta+z')
    expect(await cellCode(page, DOTS)).toContain('n = 30\n')
    await expect(slider(page, DOTS, 'n')).toHaveValue('20')
  })

  test('a slow cell ends with the last value', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    for (let i = 0; i < 5; i++) await slider(page, SLOW, 'n').press('ArrowRight')
    await expect(cellOutput(page, SLOW)).toHaveText('slept with 6', { timeout: 15000 })
    await expect(cellStatus(page, SLOW)).toHaveText(/^Done/)
  })

  test('sliders move code that readers can only look at', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, LOCKED)
    await slider(page, LOCKED, 'n').press('End')
    await expect(cellOutput(page, LOCKED)).toHaveText('99')
  })
})

test.describe('sliders on slides', () => {
  const fixture = useFixture('e2e-sliders-revealjs')

  test('arrow keys move the slider and not the deck', async ({ page }) => {
    await page.goto(`${fixture.url}#/one`)
    await expect(slider(page, 1, 'n')).toBeVisible()
    await slider(page, 1, 'n').press('ArrowRight')
    await expect(cellOutput(page, 1)).toHaveText('....', { timeout: 60000 })
    expect(await page.evaluate(() => globalThis.Reveal.getIndices().h)).toBe(1)
  })
})
