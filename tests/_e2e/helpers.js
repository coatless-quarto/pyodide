import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import { renderFixture } from '../_harness/render.js'
import { startServer } from '../_harness/serve.js'

const FIXTURE_DIR = 'tests/_fixtures'

/** The output format a fixture is rendered to. */
export const formatOf = (name) => (name.includes('revealjs') ? 'revealjs' : 'html')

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

export const statusText = (page) => page.locator('#qpyodide-status-message-text')

export const cellStatus = (page, id) => page.locator(`#qpyodide-cell-status-${id}`)

export const cellOutput = (page, id) => page.locator(`#qpyodide-output-${id}`)

/** Wait for the header to say Python is ready. */
export async function waitReady(page) {
  await expect(statusText(page)).toHaveText(/Ready/)
}

/** Click Run and wait for the run to finish one way or another. */
export async function runCell(page, id) {
  await page.locator(`#qpyodide-button-run-${id}`).click()
  await expect(cellStatus(page, id)).toHaveText(/^(Done|Error|Stopped)/)
}
