/**
 * dsh-kgv — host streaming RDF loader unit + functional tests (src/rdf-loader.js).
 *
 * Verifies the compact model build, format detection, chunked/streaming load of
 * Turtle and RDF/XML (including a bounded prefix of the 811 MB NCIt ontology),
 * and the on-disk index cache. No DSH required.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'

import { buildKnowledgeGraph, detectRdfFormat, streamRdf } from '../src/rdf-loader.js'
import { universityQuads } from './fixtures.mjs'

const n3 = await import('n3')
const rdfxml = await import('rdfxml-streaming-parser')
const loaders = { loadN3: () => Promise.resolve(n3), loadRdfXml: () => Promise.resolve(rdfxml) }
const testDir = dirname(fileURLToPath(import.meta.url))
const exampleWorkspace = process.env.PLAZA_WORKSPACE
  ?? join(testDir, '..', '..', '..', '..', 'assets', 'plaza-example-workspace')
const rawAssets = process.env.PLAZA_ASSETS ?? join(exampleWorkspace, '..')

test('buildKnowledgeGraph mirrors the client model (university fixture)', () => {
  const kg = buildKnowledgeGraph(universityQuads())
  assert.equal(kg.stats.nodeCount, 13)
  assert.equal(kg.stats.literalCount, 4)
  assert.ok(kg.stats.edgeCount > 0)
  assert.ok(kg.nodes.some((n) => n.id === 'http://example.org/uni#alice'))
  assert.ok(kg.edges.some((e) => e.source === 'http://example.org/uni#alice' && e.predicate === 'http://example.org/uni#knows'))
})

test('detectRdfFormat maps extensions and explicit formats', () => {
  assert.equal(detectRdfFormat('ncit.owl', 'auto'), 'application/rdf+xml')
  assert.equal(detectRdfFormat('ontology.rdfxml', 'auto'), 'application/rdf+xml')
  assert.equal(detectRdfFormat('graph.ttl', 'auto'), 'text/turtle')
  assert.equal(detectRdfFormat('graph.nt', 'auto'), 'application/n-triples')
  assert.equal(detectRdfFormat('x', 'application/rdf+xml'), 'application/rdf+xml')
  assert.equal(detectRdfFormat('x', 'text/n3'), 'text/turtle')
})

test('streamRdf streams a Turtle file without a byte-size cap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kgv-rdf-'))
  const path = join(dir, 'graph.ttl')
  try {
    await writeFile(path, [
      '@prefix : <http://example.org/> .',
      '@prefix owl: <http://www.w3.org/2002/07/owl#> .',
      ':Person a owl:Class .',
      ':alice a :Person ; :name "Alice" .',
    ].join('\n'))
    const res = await streamRdf({ path, limit: 10000, ...loaders })
    assert.equal(res.cached, false)
    assert.equal(res.truncated, false)
    assert.ok(res.kg.nodes.some((n) => n.id === 'http://example.org/alice'))
    assert.ok(res.kg.nodes.some((n) => n.id === 'http://example.org/Person'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('streamRdf parses a bounded prefix of ncit.owl and reports truncation', async () => {
  const path = join(rawAssets, 'kgs', 'ncit.owl')
  let progressCalls = 0
  const res = await streamRdf({
    path, limit: 5000, ...loaders,
    onProgress: () => { progressCalls += 1 },
  })
  assert.equal(res.cached, false)
  assert.equal(res.count, 5000)
  assert.equal(res.truncated, true)
  assert.ok(progressCalls > 0)
  assert.ok(res.kg.stats.nodeCount > 0)
  assert.ok(res.kg.stats.literalCount > 0)
  // The prefix is mostly annotation metadata; assert it streams a real graph.
  assert.ok(res.kg.relations.includes('rdf:type'))
})

test('streamRdf caches the bounded index to disk and returns cached:true', async () => {
  const path = join(rawAssets, 'kgs', 'ncit.owl')
  const cacheDir = await mkdtemp(join(tmpdir(), 'kgv-index-'))
  try {
    const first = await streamRdf({ path, limit: 2000, cacheDir, ...loaders })
    assert.equal(first.cached, false)
    // The second call must hit the cache (parsers would fail if re-invoked).
    const second = await streamRdf({
      path, limit: 2000, cacheDir,
      loadN3: () => { throw new Error('must not parse') },
      loadRdfXml: () => { throw new Error('must not parse') },
    })
    assert.equal(second.cached, true)
    assert.equal(second.count, 2000)
    assert.deepEqual(second.kg.stats, first.kg.stats)
    const key = createHash('sha1').update(`v2\u0000${path}\u0000application/rdf+xml\u00002000`).digest('hex')
    assert.equal(existsSync(join(cacheDir, `${key}.json`)), true)
  } finally {
    await rm(cacheDir, { recursive: true, force: true })
  }
})

test('streamRdf rejects a source with neither path nor url', async () => {
  await assert.rejects(() => streamRdf({}), /path or url/)
})
