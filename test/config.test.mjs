/** dsh-kgv — imported JSON configuration normalization. */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'

const { parseConfigDocument } = loadModule('client.config.js')

test('normalizes a configuration with metadata and an RDF URL', () => {
  const config = parseConfigDocument({
    metadata: { title: 'Example graph', publisher: 'Test' },
    url: 'https://example.org/graph.ttl',
    format: 'text/n3',
    serverLoad: true,
    serverLimit: 500000,
  })

  assert.deepEqual(config, {
    url: 'https://example.org/graph.ttl',
    format: 'text/n3',
    serverLoad: true,
    serverLimit: 500000,
    metadata: { title: 'Example graph', publisher: 'Test' },
    record: null,
  })
})

test('reads an RDF URL from metadata and accepts common aliases', () => {
  const config = parseConfigDocument({
    metadata: { rdf_url: 'https://example.org/data.owl', format: 'application/rdf+xml' },
    load_on_server: false,
  })

  assert.equal(config.url, 'https://example.org/data.owl')
  assert.equal(config.format, 'application/rdf+xml')
  assert.equal(config.serverLoad, false)
  assert.equal(config.serverLimit, null)
})

test('unwraps a Plaza-saved configuration and keeps envelope metadata', () => {
  const data = {
    url: 'https://example.org/saved.ttl',
    format: 'auto',
    nodeColors: { class: '#00ff00' },
  }
  const config = parseConfigDocument({
    schemaVersion: 1,
    tabLabel: 'Knowledge Graph 0',
    data,
  })

  assert.equal(config.url, 'https://example.org/saved.ttl')
  assert.equal(config.record, data)
  assert.equal(config.metadata.tabLabel, 'Knowledge Graph 0')
})

test('prefers the provider metadata inside a saved configuration', () => {
  const config = parseConfigDocument({
    schemaVersion: 1,
    data: {
      url: 'https://example.org/saved.ttl',
      metadata: { title: 'Provider metadata' },
    },
  })

  assert.deepEqual(config.metadata, { title: 'Provider metadata' })
})

test('collects top-level non-source fields as metadata on a direct configuration', () => {
  const config = parseConfigDocument({
    title: 'Direct config',
    description: 'Metadata beside the RDF URL',
    url: 'https://example.org/direct.ttl',
  })

  assert.deepEqual(config.metadata, {
    title: 'Direct config',
    description: 'Metadata beside the RDF URL',
  })
})

test('accepts an RDF URL in a nested source object', () => {
  const config = parseConfigDocument({
    metadata: { title: 'Nested' },
    rdf: { url: 'https://example.org/nested.ttl' },
    format: 'text/n3',
  })

  assert.equal(config.url, 'https://example.org/nested.ttl')
  assert.equal(config.format, 'text/n3')
  assert.equal(config.metadata.title, 'Nested')
})

test('allows a local path only with server loading enabled', () => {
  const config = parseConfigDocument({
    url: '/data/graphs/example.ttl',
    serverLoad: true,
  })
  assert.equal(config.url, '/data/graphs/example.ttl')
  assert.equal(config.serverLoad, true)

  assert.throws(
    () => parseConfigDocument({ url: '/data/graphs/example.ttl' }),
    /RDF URL must be an http\(s\) URL/,
  )
})

test('resolves a relative RDF source path against the config directory', () => {
  const config = parseConfigDocument({
    metadata: { title: 'Relative source' },
    url: '../kgs/example.ttl',
    serverLoad: true,
  }, { baseDir: '/workspace/configs' })
  assert.equal(config.url, '/workspace/kgs/example.ttl')
  assert.equal(config.serverLoad, true)
})

test('rejects a document without an RDF URL or without object shape', () => {
  assert.throws(() => parseConfigDocument({ metadata: { title: 'No URL' } }), /RDF URL/)
  assert.throws(() => parseConfigDocument([]), /JSON object/)
  assert.throws(() => parseConfigDocument(null), /JSON object/)
})
