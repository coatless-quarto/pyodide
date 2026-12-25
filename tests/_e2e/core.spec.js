import { test, expect } from '@playwright/test'
import { useFixture, waitReady, runCell, cellOutput, cellStatus, cellActivity, statusText, HEAVY_TEST, HEAVY_CELL } from './helpers.js'

test.describe('core cells', () => {
  const fixture = useFixture('e2e-core')

  test('boots and runs 1 + 1', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await expect(statusText(page)).toHaveText('Ready')
    await expect(page.locator('#quarto-margin-sidebar .qpyodide-panel h2')).toHaveAttribute('title', 'Ready, version 3.14.2')
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toHaveText('2')
    await expect(cellStatus(page, 1)).toHaveText(/^Done in (\d+ ms|\d+\.\d s)$/)
  })

  test('the history puts earlier code back into its cell', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 1)
    const code = page.locator('.qpyodide-interactive-area').first().locator('.view-lines')
    await expect(code).toHaveText(/1.\+.1/)
    await code.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type('2 * 3')
    await page.getByRole('button', { name: 'View history' }).click()
    await page.getByRole('button', { name: 'Reuse the code of run 1' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(code).toHaveText(/1.\+.1/)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(code).toHaveText(/2.\*.3/)
  })

  test('a run requested before ready waits, then runs', async ({ page }) => {
    await page.goto(fixture.url)
    await page.locator('#qpyodide-button-run-1').click()
    await expect(cellActivity(page, 1)).toHaveText(/ Runs when ready\.$/)
    await expect(cellOutput(page, 1)).toHaveText('2')
    await expect(cellStatus(page, 1)).toHaveText(/^Done/)
  })

  test('streams stdout while the cell is still running', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await page.locator('#qpyodide-button-run-2').click()
    await expect(cellOutput(page, 2)).toContainText('0')
    await expect(cellActivity(page, 2)).toHaveText('Running')
    await expect(cellOutput(page, 2)).not.toContainText('3')
    await expect(cellStatus(page, 2)).toHaveText(/^Done/)
    await expect(cellOutput(page, 2)).toHaveText('0\n1\n2\n3\n')
  })

  test('shows a print before a long synchronous computation finishes', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await page.locator('#qpyodide-button-run-9').click()
    await expect(cellOutput(page, 9)).toHaveText('start\n', { timeout: 2000 })
    await expect(cellActivity(page, 9)).toHaveText('Running')
    await expect(cellStatus(page, 9)).toHaveText(/^Done/)
    await expect(cellOutput(page, 9)).toHaveText('start\nend\n')
  })

  test('shows a partial line before a long synchronous computation finishes', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await page.locator('#qpyodide-button-run-10').click()
    await expect(cellOutput(page, 10)).toHaveText('partial', { timeout: 2000 })
    await expect(cellStatus(page, 10)).toHaveText(/^Done/)
    await expect(cellOutput(page, 10)).toHaveText('partial done\n')
  })

  test('keeps prints and displays in order', async ({ page }) => {
    await page.goto(fixture.url)
    await runCell(page, 3)
    const children = cellOutput(page, 3).locator(':scope > *')
    await expect(children).toHaveCount(3)
    expect(await children.evaluateAll((nodes) => nodes.map((n) => n.className))).toEqual([
      'qpyodide-output-stdout', 'qpyodide-output-html', 'qpyodide-output-stdout',
    ])
    await expect(cellOutput(page, 3).locator('.qpyodide-output-html b.x')).toHaveText('x')
  })

  test('shows a DataFrame as an HTML table', async ({ page }) => {
    await page.goto(fixture.url)
    await runCell(page, 4)
    const table = cellOutput(page, 4).locator('.qpyodide-output-html table.dataframe')
    await expect(table).toHaveCount(1)

    // Every other row has a stripe, and authors choose the colors.
    await page.addStyleTag({ content: 'html body { --qpyodide-table-header-bg: rgb(1, 2, 3); --qpyodide-table-stripe: rgb(4, 5, 6) }' })
    await expect(table.locator('thead th').first()).toHaveCSS('background-color', 'rgb(1, 2, 3)', { timeout: 5000 })
    await expect(table.locator('tbody th').nth(0)).toHaveCSS('background-image', 'none')
    await expect(table.locator('tbody th').nth(1)).toHaveCSS('background-image', /rgb\(4, 5, 6\)/, { timeout: 5000 })
  })

  test('shows a matplotlib figure without plt.show() and no stderr', { tag: '@firefox' }, async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.goto(fixture.url)
    await runCell(page, 5, { timeout: HEAVY_CELL })
    await expect(cellOutput(page, 5).locator('figure.qpyodide-figure img[src^="data:image/png"]')).toHaveCount(1)
    await expect(cellOutput(page, 5).locator('.qpyodide-output-stderr')).toHaveCount(0)
    await expect(cellStatus(page, 5)).toHaveText(/^Done/)
  })

  test('fig-width and dpi size the image', async ({ page }) => {
    test.setTimeout(HEAVY_TEST)
    await page.goto(fixture.url)
    await runCell(page, 6, { timeout: HEAVY_CELL })
    const img = cellOutput(page, 6).locator('figure.qpyodide-figure img')
    await expect(img).toHaveCount(1)
    expect(await img.evaluate((node) => node.style.width)).toBe('200px')
  })

  test('cleans tracebacks', async ({ page }) => {
    await page.goto(fixture.url)
    await runCell(page, 7)
    await expect(cellStatus(page, 7)).toHaveText('Error')
    const error = cellOutput(page, 7).locator('.qpyodide-output-error')
    await expect(error).toContainText('File "<unnamed-chunk-7>", line 2, in f\n    1/0')
    await expect(error).toContainText('ZeroDivisionError')
    await expect(error).not.toContainText('_pyodide')
  })

  test('input() explains itself in a cell without an editor', async ({ page }) => {
    await page.goto(fixture.url)
    await expect(cellOutput(page, 8).locator('.qpyodide-output-error'))
      .toContainText("input() only works in interactive cells. Assign the value in code instead.")
  })

  test('does not download matplotlib until a cell plots', async ({ page }) => {
    const requests = []
    page.on('request', (request) => requests.push(request.url()))
    await page.goto(fixture.url)
    await waitReady(page)
    expect(requests.filter((url) => /matplotlib/.test(url))).toEqual([])
  })
})

test.describe('on a phone', () => {
  const fixture = useFixture('e2e-exercise')
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true })

  test('a button looks the same after a tap', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    for (const button of [page.locator('.qpyodide-button-run').first(), page.locator('.qpyodide-button-check').first()]) {
      const look = () => button.evaluate((each) => {
        const { backgroundColor, borderColor } = getComputedStyle(each)
        return each.disabled ? 'disabled' : `${backgroundColor}, ${borderColor}`
      })
      const before = await look()
      await button.tap()
      await expect.poll(look, { timeout: 20000 }).toBe(before)
    }
  })
})

test.describe('startup cells', () => {
  const fixture = useFixture('e2e-contexts')

  test('setup, output and autorun cells run at startup', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await expect(page.locator('#qpyodide-output-area-2 .qpyodide-output')).toHaveText('42\n')
    await expect(page.locator('#qpyodide-output-area-2 .qpyodide-placeholder')).toHaveCount(0)
    await expect(cellOutput(page, 3)).toHaveText('auto\n')
    await expect(page.locator('#qpyodide-setup-area-1')).toBeHidden()
  })
})

test.describe('with load-on-demand', () => {
  const fixture = useFixture('e2e-on-demand')
  const waits = async (page) => {
    await expect(page.locator('.qpyodide-panel > h2').first()).toHaveAttribute('data-phase', 'idle')
    await expect(statusText(page)).toHaveText('Loads when you run code')
  }

  test('Python loads with the first run, after which setup cells come first', async ({ page }) => {
    const downloads = []
    page.on('request', (request) => { if (/pyodide\.(asm\.)?m?js|\.wasm/.test(request.url())) downloads.push(request.url()) })
    await page.goto(fixture.url)
    await waits(page)
    await expect(page.locator('.qpyodide-interactive-area').first()).not.toHaveAttribute('data-starting')
    await page.waitForLoadState('networkidle')
    expect(downloads).toEqual([])
    await expect(page.locator('#qpyodide-restart')).toHaveAttribute('aria-disabled', 'true')
    // The setup cell has nothing to say yet, and later the cell that runs says it.
    const setup = page.locator('.qpyodide-placeholder')
    await expect(setup).toBeHidden()

    await page.locator('#qpyodide-button-run-2').click()
    await expect(page.locator('.qpyodide-panel > h2').first()).toHaveAttribute('data-phase', 'starting')
    await expect(setup).toBeHidden()
    await expect(cellOutput(page, 2)).toHaveText('42')
    await waitReady(page)
    await expect(page.locator('#qpyodide-restart')).not.toHaveAttribute('aria-disabled')
  })

  test('a click into the code is enough to load Python', async ({ page }) => {
    await page.goto(fixture.url)
    await waits(page)
    await page.locator('#qpyodide-editor-3 .view-lines').click()
    await waitReady(page)
    await expect(cellOutput(page, 3)).toHaveText('')
  })

  test('by default Python waits while every cell is hidden', async ({ page }) => {
    await page.goto(`${fixture.baseURL}/e2e-on-demand-auto.html`)
    await waits(page)
    await page.evaluate(() => { document.getElementById('closed').hidden = false })
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toHaveText('2')
  })

  test("Python doesn't wait on a page with a cell that runs by itself", async ({ page }) => {
    await page.goto(`${fixture.baseURL}/e2e-on-demand-autorun.html`)
    await expect(cellOutput(page, 1)).toHaveText('2')
  })
})

test.describe('document packages', () => {
  const fixture = useFixture('e2e-packages')

  test('installs document packages and reports failures', async ({ page }) => {
    await page.goto(fixture.url)
    await expect(statusText(page)).toHaveText(/Ready/)
    await expect(page.locator('#qpyodide-page-status .qpyodide-page-detail')).toHaveText("Couldn't install: qpyodide-no-such-package")
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toContainText('hi')
    await expect(cellStatus(page, 1)).toHaveText(/^Done/)
  })
})

test.describe('startup failure', () => {
  const fixture = useFixture('e2e-failure')

  test('a startup failure is visible even with the status line off', async ({ page }) => {
    await page.goto(fixture.url)
    await expect(statusText(page)).toHaveText("Python couldn't start")
    await expect(page.locator('#qpyodide-status-message-text')).toHaveText(/Couldn't start: ./)
    await runCell(page, 1)
    await expect(cellStatus(page, 1)).toHaveText('Error')
    await expect(cellOutput(page, 1).locator('.qpyodide-output-error')).toContainText("Python couldn't start")
  })
})

test.describe('dashboard', () => {
  const fixture = useFixture('e2e-dashboard')

  test('long output pushes the next cell down instead of covering it', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 600 })
    await page.goto(fixture.url)
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toContainText('39')
    const [output, next] = await Promise.all(['#qpyodide-output-1', '#qpyodide-interactive-area-2'].map((cell) => page.locator(cell).boundingBox()))
    expect(next.y).toBeGreaterThanOrEqual(output.y + output.height)

    const [panel, expand] = await page.evaluate(() => ['.qpyodide-float', '.bslib-full-screen-enter'].map((part) => document.querySelector(part).getBoundingClientRect().toJSON()))
    expect(panel.right, "the Python button leaves room for the card's own").toBeLessThanOrEqual(expand.left)
  })
})

test.describe('revealjs', () => {
  const fixture = useFixture('e2e-revealjs')

  test('revealjs cell on slide 2 has a sized editor', async ({ page }) => {
    await page.goto(fixture.url)
    await page.waitForFunction(() => globalThis.Reveal?.isReady?.())
    await page.evaluate(() => globalThis.Reveal.slide(2))
    const editor = page.locator('#qpyodide-editor-1 .monaco-editor')
    await expect(editor).toHaveCount(1)
    await expect.poll(() => editor.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(0)
    const sizes = await page.evaluate(() => {
      const line = document.querySelector('#qpyodide-editor-1 .view-line')
      const slideText = document.querySelector('.reveal .slides section.present p')
      return { editor: parseFloat(getComputedStyle(line).fontSize), slide: parseFloat(getComputedStyle(slideText).fontSize) }
    })
    expect(sizes.editor).toBeGreaterThan(0)
    expect(sizes.editor).toBeLessThan(sizes.slide)
    await waitReady(page)
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toHaveText('2')

    const gap = await page.evaluate(() => {
      const [first, second] = [...document.querySelectorAll('.qpyodide-interactive-area')].map((cell) => cell.getBoundingClientRect())
      return second.top - first.bottom
    })
    expect(gap, 'cells on a slide have room between them').toBeGreaterThan(4)

    // The menu's list of slides has the marks of a table of contents.
    await runCell(page, 2)
    await expect(page.locator('[data-panel="Slides"] li', { hasText: 'Second' }).locator('.qpyodide-toc-mark')).toHaveAttribute('data-phase', 'done')
    await expect(page.locator('.qpyodide-menu-status')).toHaveText('Python Ready')

    // The window sits outside the slides, which is where reveal sets its fonts.
    await page.evaluate(() => qpyodide.history.openDialog())
    const dialog = page.locator('#qpyodide-history-dialog')
    const slideFont = await page.locator('.reveal').evaluate((node) => getComputedStyle(node).fontFamily)
    await expect(dialog.locator('h2')).toHaveCSS('font-family', slideFont, { timeout: 5000 })
    await expect(dialog.locator('pre').first()).toHaveCSS('font-family', /mono/i, { timeout: 5000 })

    // Its keys are not for the slides, wherever the reader has clicked.
    await dialog.locator('h2').click()
    const slide = () => page.evaluate(() => [globalThis.Reveal.getIndices().h, globalThis.Reveal.isOverview()])
    const before = await slide()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await slide()).toEqual(before)
  })
})

test.describe('typing on slides', () => {
  const fixture = useFixture('e2e-revealjs')

  test('letters go into the code, not to the shortcuts of the slides', async ({ page }) => {
    await page.goto(fixture.url)
    await page.waitForFunction(() => globalThis.Reveal?.isReady?.())
    await page.evaluate(() => globalThis.Reveal.slide(2))
    const lines = page.locator('#qpyodide-editor-1 .view-lines')
    await lines.click({ timeout: 20_000 })
    await page.keyboard.press('ControlOrMeta+A')
    // N is for the next slide and M opens the menu.
    await page.keyboard.type('nm')
    await expect(lines).toHaveText('nm', { timeout: 5000 })
    expect(await page.evaluate(() => [globalThis.Reveal.getIndices().h, globalThis.Reveal.getPlugin('menu').isOpen()])).toEqual([2, false])
  })
})

test.describe('startup on slides', () => {
  const fixture = useFixture('e2e-revealjs')

  test('every slide says what Python is doing until it is ready', { tag: '@firefox' }, async ({ page }) => {
    let download
    const held = new Promise((resolve) => { download = resolve })
    await page.route('**/pyodide.mjs', async (route) => {
      await held
      await route.continue()
    })
    // Firefox only calls a page loaded once its worker has its imports.
    await page.goto(fixture.url, { waitUntil: 'commit' })
    await page.waitForFunction(() => globalThis.Reveal?.isReady?.())
    const message = page.locator('.qpyodide-toast')
    for (const slide of [0, 1, 2]) {
      await page.evaluate((index) => globalThis.Reveal.slide(index), slide)
      await expect(message).toBeVisible()
      await expect(message).toContainText('Loading Python…')
      await expect(message).toBeInViewport({ ratio: 1 })
    }
    download()
    await expect(message).toContainText('Python is ready')

    // It leads to the menu, whose tools say the same from then on.
    await message.getByRole('button', { name: 'menu under Tools' }).click()
    await expect(page.locator('#qpyodide-restart')).toBeInViewport({ ratio: 1 })
    await expect(message).toBeHidden()
    await page.evaluate(() => globalThis.Reveal.getPlugin('menu').closeMenu())

    // The space bar presses its button and leaves the slide alone.
    await page.evaluate(() => qpyodide.page.engine.restart())
    await expect(message).toBeVisible()
    await message.getByRole('button', { name: 'Close' }).focus()
    await page.keyboard.press(' ')
    await expect(message).toBeHidden()
    expect(await page.evaluate(() => globalThis.Reveal.getIndices().h)).toBe(2)
  })
})

test.describe('oldest supported Pyodide', () => {
  const fixture = useFixture('e2e-floor')

  test('boots on Pyodide 0.27.2', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await runCell(page, 1)
    await expect(cellOutput(page, 1)).toHaveText('(3, 12)')
    await runCell(page, 2)
    await expect(cellOutput(page, 2).locator('figure.qpyodide-figure img[src^="data:image/png"]')).toHaveCount(1)
    await expect(cellOutput(page, 2).locator('.qpyodide-output-stderr')).toHaveCount(0)
    await runCell(page, 3)
    const error = cellOutput(page, 3).locator('.qpyodide-output-error')
    await expect(error).toContainText('File "<unnamed-chunk-3>", line 2, in f\n    1/0')
    await expect(error).toContainText('ZeroDivisionError: division by zero')
    await expect(error).toContainText('direct cause')
    await expect(error).toContainText('RuntimeError: wrapped')
    await expect(error).not.toContainText('_pyodide')
  })
})

test.describe('many cells', () => {
  const fixture = useFixture('e2e-many-cells')

  test('many cells create editors lazily', async ({ page }) => {
    await page.goto(fixture.url)
    await waitReady(page)
    await expect(page.locator('#qpyodide-editor-1 .monaco-editor')).toHaveCount(1)
    expect(await page.locator('.monaco-editor').count()).toBeLessThan(40)
    await expect(page.locator('#qpyodide-editor-40 .monaco-editor')).toHaveCount(0)
    await page.locator('#qpyodide-interactive-area-40').scrollIntoViewIfNeeded()
    await expect(page.locator('#qpyodide-editor-40 .monaco-editor')).toHaveCount(1)
    await runCell(page, 40)
    await expect(cellOutput(page, 40)).toHaveText('40\n')
  })
})
