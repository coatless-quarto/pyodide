import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const FIXTURE_DIR = path.resolve('tests/_fixtures')

const OUTPUT_EXTENSIONS = { html: 'html', revealjs: 'html' }

/**
 * Render a fixture and return its HTML along with everything Quarto wrote to
 * stderr, which is where `quarto.log.warning` ends up.
 */
export function renderFixtureWithLog(name, to = 'html') {
  const result = spawnSync('quarto', ['render', `${name}.qmd`, '--to', to], {
    cwd: FIXTURE_DIR,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    throw new Error(`quarto render ${name}.qmd failed:\n${result.stderr}`)
  }
  const extension = OUTPUT_EXTENSIONS[to] ?? 'html'
  return {
    html: readFileSync(path.join(FIXTURE_DIR, `${name}.${extension}`), 'utf8'),
    log: `${result.stdout}\n${result.stderr}`,
  }
}

/** Render a fixture and return its HTML. */
export function renderFixture(name, to = 'html') {
  return renderFixtureWithLog(name, to).html
}

/**
 * Replace concrete Pyodide versions with a placeholder, so tests do not fail
 * on every version bump.
 */
export function normalizeVersion(html) {
  return html.replace(/v\d+\.\d+\.\d+/g, 'vX.Y.Z')
}
