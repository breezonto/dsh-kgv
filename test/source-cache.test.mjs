/**
 * dsh-kgv — host source-cache unit tests (src/source-cache.js).
 *
 * Verifies default-directory resolution, cache-key stability, fetch + disk
 * caching, cache hits, and size/URL validation. No DSH required.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { defaultSourceCacheDir, sourceCacheKey, fetchRdfSource } from '../src/source-cache.js'

test('defaultSourceCacheDir resolves to <home>/.dsh/kgv-source-cache', () => {
  assert.equal(defaultSourceCacheDir({ HOME: '/home/alice' }), '/home/alice/.dsh/kgv-source-cache')
})

test('sourceCacheKey is stable and url-specific', () => {
  const a = sourceCacheKey('https://example.org/a.ttl')
  const b = sourceCacheKey('https://example.org/a.ttl')
  const c = sourceCacheKey('https://example.org/b.ttl')
  assert.equal(a, b)
  assert.notEqual(a, c)
})

test('fetchRdfSource fetches, caches to disk, and returns cached:false then cached:true', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kgv-cache-'))
  try {
    const fetcher = async () => ({ ok: true, status: 200, text: async () => '@prefix : <http://x/> .\n:a :b :c .\n' })
    const first = await fetchRdfSource('https://example.org/graph.ttl', { cacheDir: dir, fetchImpl: fetcher })
    assert.equal(first.cached, false)
    assert.match(first.text, /:a :b :c/)

    // Second call must hit the cache (fetcher would return different text).
    const second = await fetchRdfSource('https://example.org/graph.ttl', { cacheDir: dir, fetchImpl: async () => { throw new Error('must not fetch') } })
    assert.equal(second.cached, true)
    assert.match(second.text, /:a :b :c/)

    const cachedPath = join(dir, `${sourceCacheKey('https://example.org/graph.ttl')}.txt`)
    assert.match(await readFile(cachedPath, 'utf8'), /:a :b :c/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('fetchRdfSource rejects non-http URLs', async () => {
  await assert.rejects(() => fetchRdfSource('file:///tmp/x.ttl', { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '' }) }), /http\(s\)/)
})

test('fetchRdfSource rejects oversized sources', async () => {
  const fetcher = async () => ({ ok: true, status: 200, text: async () => 'x'.repeat(1000) })
  await assert.rejects(() => fetchRdfSource('https://example.org/big.ttl', { cacheDir: null, maxBytes: 10, fetchImpl: fetcher }), /too large/)
})
