/**
 * dsh-kgv test harness — load a package-local client chunk's factory without a
 * browser, so its exported pure functions can be unit-tested in Node.
 *
 * Each `client.*.js` chunk is a browser script that registers itself via
 * `window.__ModuleLoader__.load({ id, chunk, factory })`. We evaluate that
 * script in the *current* realm (via `new Function`) with a minimal `window`
 * that records the registration, then materialize the factory with a strict
 * `require` stub — the pure chunks never call `require`, so a stray call fails
 * the test loudly. Running in the current realm keeps the exported objects
 * deep-equal-comparable with test literals.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// harness lives at <plugin>/test/harness/, so the plugin root is two levels up.
const PLUGIN_ROOT = fileURLToPath(new URL('../..', import.meta.url))
// Client-side sources live under src/.
const CLIENT_DIR = join(PLUGIN_ROOT, 'src')

/** Evaluate a chunk file and return its registration `{ id, chunk, factory }`. */
export function loadChunkRegistration(filePath) {
  const source = readFileSync(filePath, 'utf8')
  let registration = null

  const window = { console }
  window.window = window
  window.self = window
  window.__ModuleLoader__ = {
    load(reg) {
      if (registration !== null) throw new Error(`duplicate __ModuleLoader__.load in ${filePath}`)
      registration = reg
    },
  }

  // Evaluate in the current realm so the chunk's plain objects/arrays share the
  // test realm's prototypes (deepStrictEqual then compares them correctly).
  const run = new Function('window', 'self', source)
  run(window, window)

  if (registration === null) throw new Error(`${filePath} did not call __ModuleLoader__.load`)
  return registration
}

/** Materialize a chunk: run its factory with a strict `require` and return its exports. */
export function materializeChunk(filePath) {
  const registration = loadChunkRegistration(filePath)
  const require = (specifier) => {
    throw new Error(`unexpected require("${specifier}") from pure chunk ${filePath}`)
  }
  require.async = async (specifier) => {
    throw new Error(`unexpected require.async("${specifier}") from pure chunk ${filePath}`)
  }
  require.asset = (reference) => reference
  const exports = registration.factory(require)
  if (exports === null || typeof exports !== 'object') {
    throw new Error(`${filePath} factory returned no exports object`)
  }
  return exports
}

/** Convenience: materialize a chunk by its file name under `src/`. */
export function loadModule(fileName) {
  return materializeChunk(join(CLIENT_DIR, fileName))
}

export function pluginRoot() {
  return PLUGIN_ROOT
}

export function clientDir() {
  return CLIENT_DIR
}
