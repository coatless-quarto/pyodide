import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, HEAVY_TEST, HEAVY_CELL } from './helpers.js'

const DECK_HEIGHT = 700

test.describe('plots on slides', () => {
  const fixture = useFixture('e2e-plots-revealjs')

  /** Run the cell on a slide, and tell where everything is, in the slide's own pixels. */
  const show = async (page, number) => {
    await page.evaluate((index) => globalThis.Reveal.slide(index), number)
    await runCell(page, number, { timeout: HEAVY_CELL })
    // Slides move in.
    await page.waitForTimeout(900)
    return page.locator('.slides section').nth(number).evaluate((section) => {
      const scale = section.getBoundingClientRect().width / section.offsetWidth
      const top = (section.closest('.scroll-page') ?? document.querySelector('.slides')).getBoundingClientRect().top
      const at = (node) => {
        const box = node.getBoundingClientRect()
        return { left: box.left / scale, right: box.right / scale, top: (box.top - top) / scale, bottom: (box.bottom - top) / scale, width: box.width / scale }
      }
      const output = section.querySelector('.qpyodide-output')
      return {
        top: at(section.querySelector('h2')).top,
        bottom: Math.max(...[...section.children].map((node) => at(node).bottom)),
        code: at(section.querySelector('.qpyodide-editor')),
        plots: [...section.querySelectorAll('.qpyodide-figure > img')].filter((plot) => plot.offsetWidth).map(at),
        scrolls: output.scrollHeight > output.clientHeight + 1,
      }
    })
  }

  test('plots take the room next to the code, or share a row', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.setViewportSize({ width: 1050, height: 700 })
    await page.goto(fixture.url)
    await waitReady(page)
    const message = page.locator('.qpyodide-toast')
    await expect(message).toContainText('Python is ready')

    const one = await show(page, 1)
    await expect(message, 'it would cover the plot').toBeHidden({ timeout: 1000 })
    expect(one.plots[0].left).toBeGreaterThanOrEqual(one.code.right)
    expect(one.plots[0].width).toBeGreaterThan(450)
    expect(one.bottom).toBeLessThanOrEqual(DECK_HEIGHT)
    expect(await show(page, 1)).toEqual(one)

    // Without a plot, the code has the whole width again.
    await page.evaluate(() => globalThis.qpyodide.page.cells.find((cell) => cell.id === 1).editor.setValue('1 + 1'))
    const none = await show(page, 1)
    expect(none.plots).toEqual([])
    expect(none.code.width).toBeGreaterThan(900)

    const two = await show(page, 2)
    expect(two.plots.map(({ top }) => Math.round(top))).toEqual(Array(2).fill(Math.round(two.plots[0].top)))
    expect(two.plots[0].width).toBeGreaterThan(350)
    expect(two.bottom).toBeLessThanOrEqual(DECK_HEIGHT)

    const many = await show(page, 6)
    expect(many.plots).toHaveLength(1)
    expect(many.plots[0].width).toBeGreaterThan(450)
    expect(many.bottom).toBeLessThanOrEqual(DECK_HEIGHT)
    const small = page.locator('.slides section').nth(6).getByRole('button', { name: /^Show plot/ })
    await expect(small).toHaveCount(4)
    await small.nth(2).click()
    await expect(small.nth(2)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.slides section').nth(6).locator('.qpyodide-figure > img:visible')).toHaveAttribute('alt', /3 from/)
  })

  test('long text scrolls in the cell, and nothing is left out', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.setViewportSize({ width: 1050, height: 700 })
    await page.goto(fixture.url)
    await waitReady(page)

    const long = await show(page, 3)
    expect(long.scrolls).toBe(true)
    expect(long.plots[0].width).toBeGreaterThan(350)
    expect(long.plots[0].bottom).toBeLessThanOrEqual(DECK_HEIGHT)
    expect(long.bottom).toBeLessThanOrEqual(DECK_HEIGHT)

    // The slide scrolls, so the plot can be as large as the author wants it.
    expect((await show(page, 4)).plots[0].width).toBeCloseTo(640, -1)

    const middle = await show(page, 5)
    expect(middle.plots[0].width).toBeGreaterThan(450)
    expect(middle.top).toBeGreaterThanOrEqual(0)
    expect(middle.bottom).toBeLessThanOrEqual(DECK_HEIGHT)
  })

  test('a phone keeps plots large, as there is room below the slide', async ({ browser }) => {
    test.setTimeout(HEAVY_TEST)
    const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true })
    const page = await phone.newPage()
    await page.goto(fixture.url)
    await waitReady(page)
    expect((await show(page, 1)).plots[0].width).toBeCloseTo(640, -1)
    const long = await show(page, 3)
    expect(long.bottom).toBeLessThanOrEqual(await page.evaluate(() => innerHeight / globalThis.Reveal.getScale()))
    await phone.close()
  })
})
