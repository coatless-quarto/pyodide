import { readdirSync, writeFileSync } from 'node:fs'
import { renderFixture } from '../_harness/render.js'
import { formatOf } from './helpers.js'

const FIXTURE_DIR = 'tests/_fixtures'

/** 40 interactive cells, far enough apart that most start off screen. */
function writeManyCells() {
  const filler = Array.from({ length: 6 }, (_, i) => `Filler paragraph ${i + 1} to keep cells apart.`).join('\n\n')
  const cells = Array.from({ length: 40 }, (_, i) => `${filler}\n\n\`\`\`{pyodide-python}\nprint(${i + 1})\n\`\`\``)
  writeFileSync(
    `${FIXTURE_DIR}/e2e-many-cells.qmd`,
    ['---', 'title: E2E many cells', 'format: html', 'engine: markdown', 'filters:', '  - pyodide', '---', '', ...cells, ''].join('\n'),
  )
}

/**
 * Render every e2e fixture once, one at a time, before any worker starts, so
 * parallel workers never run `quarto render` in the same directory at once.
 */
export default async function globalSetup() {
  writeManyCells()
  const names = readdirSync(FIXTURE_DIR)
    .filter((file) => /^e2e-.*\.qmd$/.test(file))
    .map((file) => file.replace(/\.qmd$/, ''))
  for (const name of names) renderFixture(name, formatOf(name))
}
