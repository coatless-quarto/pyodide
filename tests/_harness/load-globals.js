import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { JSDOM } from 'jsdom'

const EXTENSION_DIR = path.resolve('_extensions/pyodide')

const readExtensionFile = (file) => readFileSync(path.join(EXTENSION_DIR, file), 'utf8')

/**
 * The extension's page scripts are plain scripts that attach to
 * `globalThis.qpyodide`, not modules, so they cannot be imported. Evaluate
 * them in order inside one jsdom context and hand back the context so tests
 * can reach what they defined.
 *
 * `globals` is assigned onto the context before any file runs, for stubs such
 * as Worker, require, monaco, IntersectionObserver or requestAnimationFrame.
 * `runScripts: 'dangerously'` lets scripts the code under test inserts run.
 */
export function loadBrowserScripts(
  files,
  { bodyHtml = '', globals = {}, runScripts = 'outside-only', url = 'https://example.test/docs/page.html' } = {},
) {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    runScripts,
    url,
    pretendToBeVisual: true,
  })
  const context = dom.getInternalVMContext()

  // dom.getInternalVMContext() is a separate V8 realm with its own Date
  // constructor, so vi.useFakeTimers()/vi.setSystemTime() in the host realm
  // has no effect on `new Date()` calls made by the evaluated script. Proxy
  // the context's Date through to the host realm's live binding so fake
  // timers set by tests apply to code running inside the context too.
  Object.defineProperty(context, 'Date', {
    configurable: true,
    get: () => globalThis.Date,
  })

  Object.assign(context, globals)

  for (const file of files) {
    vm.runInContext(readExtensionFile(file), context, { filename: file })
  }
  return context
}

/**
 * Evaluate a worker script in a bare context whose `self` is the context
 * itself, the way a worker's global scope is.
 */
export function loadWorkerScript(file, globals = {}) {
  const context = vm.createContext({ ...globals })
  context.self = context
  vm.runInContext(readExtensionFile(file), context, { filename: file })
  return context
}
