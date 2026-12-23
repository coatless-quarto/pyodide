import { test, expect } from '@playwright/test'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { startServer } from '../_harness/serve.js'
import { useFixture, waitReady, runCell, cellOutput, cellStatus, cellActivity } from './helpers.js'

// Cells in e2e-isolation.qmd
const SET_X = 1
const LOOP = 2
const X_PLUS_1 = 3

// The server sends no isolation headers, like GitHub Pages.
test.describe('isolation on a plain host, by default', () => {
  const fixture = useFixture('e2e-isolation')
  const isolated = (page) => page.evaluate(() => globalThis.crossOriginIsolated)
  const cameFrom = (page) => page.evaluate(() => performance.getEntriesByType('navigation')[0].type)

  test('Stop keeps variables, after one reload on the first visit', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    expect(await isolated(page)).toBe(true)
    expect(await cameFrom(page)).toBe('reload')

    await runCell(page, SET_X)
    await page.locator(`#qpyodide-button-run-${LOOP}`).click()
    await expect(cellActivity(page, LOOP)).toHaveText('Running')
    await page.locator(`#qpyodide-button-stop-${LOOP}`).click()
    await expect(cellStatus(page, LOOP)).toHaveText('Stopped')
    await expect(cellOutput(page, LOOP)).toHaveText('Execution interrupted.')
    await runCell(page, X_PLUS_1)
    await expect(cellOutput(page, X_PLUS_1)).toHaveText('42')

    await page.goto(fixture.url)
    await waitReady(page)
    expect(await isolated(page)).toBe(true)
    expect(await cameFrom(page), 'the second visit needs no reload').toBe('navigate')
  })

  test('images from other sites still load, and other pages of the site stay as they are', async ({ page }) => {
    const other = await startServer('docs')
    try {
      await page.goto(fixture.url)
      await waitReady(page)
      expect(await isolated(page)).toBe(true)
      const width = await page.evaluate((src) => new Promise((resolve) => {
        const image = new Image()
        image.onload = () => resolve(image.naturalWidth)
        image.onerror = () => resolve(0)
        image.src = src
      }), `http://127.0.0.1:${other.port}/pyodide-logo.svg`)
      expect(width).toBeGreaterThan(0)

      await page.goto(`${fixture.baseURL}/e2e-interaction.html`)
      await waitReady(page)
      expect(await isolated(page), 'this one turns it off').toBe(false)
    } finally {
      other.server.close()
    }
  })

  test('a page that embeds another one is left alone, so the embedded page loads', async ({ page }) => {
    await page.goto(`${fixture.baseURL}/e2e-embed.html`)
    await waitReady(page)
    expect(await isolated(page)).toBe(false)
    expect(await cameFrom(page)).toBe('navigate')
    await expect(page.frameLocator('#embedded').locator('h1')).toBeVisible()
  })

  test('a document opened from disk runs Python', { tag: '@firefox' }, async ({ page }) => {
    await page.goto(pathToFileURL(path.resolve('tests/_fixtures/e2e-one-file.html')).href)
    await waitReady(page)
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toHaveText('2')
  })

  test('the speaker view of an isolated deck shows its slides', async ({ page }) => {
    await page.goto(`${fixture.baseURL}/e2e-revealjs.html`)
    await waitReady(page)
    expect(await isolated(page)).toBe(true)
    const [notes] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('s')])
    await expect(notes.frameLocator('#current-slide iframe').locator('.reveal .slides')).toBeAttached()
  })
})
