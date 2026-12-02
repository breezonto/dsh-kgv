/**
 * dsh-kgv — thumbnail host-helper unit tests (src/thumbnail-helpers.js).
 *
 * These helpers are pure Node functions (no DSH imports), so they run directly
 * against the Node test runner.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  sanitizeThumbnailFilename,
  normalizeThumbnailOffset,
  defaultThumbnailDir,
  decodeDataUrl,
  cacheThumbnailFile,
  resolveThumbnailDataUrl,
  applyThumbnailToRecord,
  kgvSetNodeThumbnail,
  thumbnailCacheName,
  thumbnailFileUrl,
  contentTypeForFilename,
} from '../src/thumbnail-helpers.js'

test('sanitizeThumbnailFilename turns an IRI into a safe file stem', () => {
  assert.equal(sanitizeThumbnailFilename('http://example.org/uni#alice'), 'http_example.org_uni_alice')
  assert.equal(sanitizeThumbnailFilename('_:b0'), 'b0')
  assert.equal(sanitizeThumbnailFilename(''), 'node')
})

test('normalizeThumbnailOffset clamps to a finite -500..500 range', () => {
  assert.equal(normalizeThumbnailOffset(10), 10)
  assert.equal(normalizeThumbnailOffset('-3.5'), -3.5)
  assert.equal(normalizeThumbnailOffset(9999), 500)
  assert.equal(normalizeThumbnailOffset('x'), 0)
})

test('defaultThumbnailDir resolves to <home>/.dsh/thumbnails', () => {
  assert.equal(defaultThumbnailDir({ HOME: '/home/alice' }), join('/home/alice', '.dsh', 'thumbnails'))
  assert.equal(defaultThumbnailDir({}), join(homedir(), '.dsh', 'thumbnails'))
})

test('decodeDataUrl extracts extension and buffer', () => {
  const decoded = decodeDataUrl('data:image/png;base64,aGVsbG8=')
  assert.deepEqual({ ext: decoded.ext, text: decoded.buffer.toString('utf8') }, { ext: 'png', text: 'hello' })
  assert.equal(decodeDataUrl('not-a-data-url'), null)
})

test('cacheThumbnailFile writes a base64 data URL to the directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kgv-thumb-'))
  try {
    const path = await cacheThumbnailFile(dir, 'node1', 'data:image/jpeg;base64,aGVsbG8=')
    assert.equal(path, join(dir, 'node1.jpeg'))
    assert.equal((await readFile(path)).toString('utf8'), 'hello')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolveThumbnailDataUrl passes data URLs through and fetches http(s)', async () => {
  assert.equal(await resolveThumbnailDataUrl('data:image/png;base64,aGk='), 'data:image/png;base64,aGk=')

  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => new TextEncoder().encode('pic').buffer,
    headers: { get: (k) => (k === 'content-type' ? 'image/png' : null) },
  })
  const result = await resolveThumbnailDataUrl('https://example.com/a.png', fakeFetch)
  assert.equal(result, `data:image/png;base64,${Buffer.from('pic').toString('base64')}`)

  await assert.rejects(() => resolveThumbnailDataUrl('file:///x.png'), /http\(s\) URL or a data URL/)
  await assert.rejects(
    () => resolveThumbnailDataUrl('https://example.com/x.png', async () => ({ ok: false, status: 404 })),
    /HTTP 404/,
  )
})

test('applyThumbnailToRecord merges immutably and clamps offsets', () => {
  const next = applyThumbnailToRecord({ url: 'u', nodeThumbnails: { a: { src: 'x', offsetX: 1, offsetY: 2 } } }, 'b', 'data:image/png;base64,aGk=', 99, 'bad')
  assert.equal(next.url, 'u')
  assert.equal(next.nodeThumbnails.a.src, 'x') // existing entry preserved
  assert.deepEqual(next.nodeThumbnails.b, { src: 'data:image/png;base64,aGk=', offsetX: 99, offsetY: 0 })
})

test('kgvSetNodeThumbnail resolves, caches, and persists to the kgv tab record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kgv-tool-'))
  try {
    let saved = null
    const ctx = {
      plaza: {
        getState: async () => ({ tabs: [{ id: 'kgv', providerId: 'kgv' }] }),
        getTabRecord: async () => ({ url: 'https://example/graph.ttl' }),
        putTabRecord: async (_id, record) => { saved = record },
      },
    }

    const result = await kgvSetNodeThumbnail(
      ctx,
      { nodeId: 'http://example.org/uni#alice', imageUrl: 'data:image/png;base64,aGVsbG8=', offsetX: 5, thumbnailDir: dir },
      {},
    )

    assert.equal(result.ok, true)
    assert.ok(result.src.startsWith('/api/kgv-thumbnails/file?dir='), result.src)
    assert.ok(result.src.includes('name=http_example.org_uni_alice.png'), result.src)
    assert.ok(result.cachedPath.endsWith('.png'))
    assert.equal(result.dir, dir)
    assert.equal(saved.thumbnailDir, dir) // directory used is persisted back
    assert.equal(saved.nodeThumbnails['http://example.org/uni#alice'].src, result.src)
    assert.equal(saved.nodeThumbnails['http://example.org/uni#alice'].offsetX, 5)
    assert.equal(saved.nodeThumbnails['http://example.org/uni#alice'].offsetY, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('kgvSetNodeThumbnail persists the default directory when none is given', async () => {
  const base = await mkdtemp(join(tmpdir(), 'kgv-tool-default-'))
  try {
    let saved = null
    const ctx = {
      plaza: {
        getState: async () => ({ tabs: [{ id: 'kgv', providerId: 'kgv' }] }),
        getTabRecord: async () => ({ url: 'https://example/graph.ttl' }),
        putTabRecord: async (_id, record) => { saved = record },
      },
    }

    const expectedDir = join(base, '.dsh', 'thumbnails')
    const result = await kgvSetNodeThumbnail(
      ctx,
      { nodeId: 'http://example.org/uni#alice', imageUrl: 'data:image/png;base64,aGVsbG8=' },
      { HOME: base },
    )

    assert.equal(result.ok, true)
    assert.equal(result.dir, expectedDir)
    assert.equal(saved.thumbnailDir, expectedDir)
    assert.ok(saved.nodeThumbnails['http://example.org/uni#alice'].src.startsWith('/api/kgv-thumbnails/file?'), saved.nodeThumbnails['http://example.org/uni#alice'].src)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('thumbnailCacheName, thumbnailFileUrl, and contentTypeForFilename', () => {
  assert.equal(thumbnailCacheName('http://example.org/uni#alice', 'data:image/jpeg;base64,aGk='), 'http_example.org_uni_alice.jpeg')
  assert.equal(thumbnailFileUrl('/tmp/x', 'n.png'), '/api/kgv-thumbnails/file?dir=%2Ftmp%2Fx&name=n.png')
  assert.equal(contentTypeForFilename('a.png'), 'image/png')
  assert.equal(contentTypeForFilename('a.jpeg'), 'image/jpeg')
  assert.equal(contentTypeForFilename('a.webp'), 'image/webp')
  assert.equal(contentTypeForFilename('a.unk'), 'application/octet-stream')
})

test('kgvSetNodeThumbnail fails when no kgv tab is open', async () => {
  const ctx = { plaza: { getState: async () => ({ tabs: [] }) } }
  await assert.rejects(
    () => kgvSetNodeThumbnail(ctx, { nodeId: 'x', imageUrl: 'data:image/png;base64,aGk=' }, {}),
    /no Knowledge Graph tab/,
  )
})
