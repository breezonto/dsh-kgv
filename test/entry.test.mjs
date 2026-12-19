/**
 * dsh-kgv — entry-module registration smoke test (client.js).
 *
 * Verifies the entry materializes cleanly (only `react`/`react-dom` at
 * materialization time) and registers the `kgv` data view with `plazaClient`.
 * This exercises the registration wiring without a browser; rendering the
 * React components themselves is exercised by the browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { loadChunkRegistration, clientDir } from './harness/load-chunk.mjs'

test('entry materializes and registers the kgv data view', () => {
  const registration = loadChunkRegistration(join(clientDir(), 'client.js'))
  assert.equal(registration.id, '@local/dsh-kgv')
  assert.equal(registration.chunk, undefined) // the entry, not a chunk

  const reactStub = {
    Component: class extends Object {},
    createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
    useMemo: (fn) => fn(),
  }

  const reactDomStub = { createPortal: (node) => node }
  const require = (specifier) => {
    if (specifier === 'react') return reactStub
    if (specifier === 'react-dom') return reactDomStub
    throw new Error(`unexpected require("${specifier}") at materialization`)
  }
  require.async = async (specifier) => {
    throw new Error(`require.async("${specifier}") must not run at materialization`)
  }
  require.asset = (reference) => reference

  const exports = registration.factory(require)
  assert.deepEqual(exports.inject, ['plazaClient', 'remote', 'remote.workspaceFiles', 'remote.terminal'])
  assert.equal(typeof exports.apply, 'function')

  let registered = null
  const ctx = {
    plazaClient: {
      register(def) { registered = def; return () => {} },
    },
    effect() {},
  }
  exports.apply(ctx)

  assert.ok(registered, 'apply must register a data view')
  assert.equal(registered.id, 'kgv')
  assert.equal(registered.label, 'Knowledge Graph')
  assert.equal(typeof registered.canvas, 'function')
  assert.equal(typeof registered.editor, 'function')
  assert.equal(registered.openable, true)
  assert.equal(registered.hideConfigSave, true)
})
