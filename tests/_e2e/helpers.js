import { existsSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { renderFixture } from '../_harness/render.js'
import { startServer } from '../_harness/serve.js'

const FIXTURE_DIR = 'tests/_fixtures'

/** The output format a fixture is rendered to. */
export const formatOf = (name) => ['revealjs', 'dashboard'].find((format) => name.includes(format)) ?? 'html'

/**
 * Serve the rendered fixtures. global-setup.js renders every e2e fixture
 * before the workers start; a fixture it missed is rendered here.
 */
export async function serveFixture(name, { isolated = false } = {}) {
  if (!existsSync(path.join(FIXTURE_DIR, `${name}.html`))) renderFixture(name, formatOf(name))
  const { server, port } = await startServer(FIXTURE_DIR, { isolated })
  const baseURL = `http://127.0.0.1:${port}`
  return {
    baseURL,
    url: `${baseURL}/${name}.html`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.()
      server.close(resolve)
    }),
  }
}

/** What the page says about Python: in the panel, or the title line where there is no panel. */
export const statusText = (page) =>
  page.locator('#qpyodide-page-status .qpyodide-page-headline, .reveal #qpyodide-status-message-text').first()

export const cellStatus = (page, id) => page.locator(`#qpyodide-cell-status-${id}`)

/** What a busy cell says it is doing. The line only shows if that takes a moment. */
export const cellActivity = (page, id) => page.locator(`#qpyodide-activity-${id}:not([hidden]) .qpyodide-activity-message`)

export const cellOutput = (page, id) => page.locator(`#qpyodide-output-${id}`)

/** Wait for the page to say Python is ready. */
export async function waitReady(page) {
  await expect(statusText(page)).toHaveText(/Ready/)
}

/**
 * Time for a test whose cell downloads several megabytes of packages
 * (matplotlib, plotly, bokeh) on a cold cache, while the other worker's
 * test may be downloading too. Pass HEAVY_CELL to runCell in such a test.
 */
export const HEAVY_TEST = 300000
export const HEAVY_CELL = 240000

/** Click Run and wait for the run to finish one way or another. */
export async function runCell(page, id, { timeout } = {}) {
  await page.locator(`#qpyodide-button-run-${id}`).click()
  await expect(cellStatus(page, id)).toHaveText(/^(Done|Error|Stopped)/, { timeout })
}

/** Serve one fixture for every test in the enclosing describe. */
export function useFixture(name, options) {
  const fixture = {}
  test.beforeAll(async () => {
    Object.assign(fixture, await serveFixture(name, options))
  })
  test.afterAll(async () => {
    await fixture.close?.()
  })
  return fixture
}

/** Count animation frames from the first script on, to measure responsiveness. */
export async function countFrames(page) {
  await page.addInitScript(() => {
    globalThis.__qpyodideFrames = 0
    const tick = () => {
      globalThis.__qpyodideFrames += 1
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

export const frames = (page) => page.evaluate(() => ({ count: globalThis.__qpyodideFrames, at: performance.now() }))

export const frameRate = (before, after) => (after.count - before.count) / ((after.at - before.at) / 1000)

/**
 * The page's frame rate with nothing running. It varies widely between
 * machines and with their load, so compare a busy page against this.
 */
export async function idleFrameRate(page) {
  const before = await frames(page)
  await page.waitForTimeout(2000)
  return frameRate(before, await frames(page))
}

/** The current code of the cell with this id, from its editor if it has one. */
export const cellCode = (page, id) => page.evaluate((cellId) => globalThis.qpyodide.page.cells.find((c) => c.id === cellId).code, id)
