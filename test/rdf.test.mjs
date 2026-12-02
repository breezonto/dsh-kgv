/**
 * dsh-kgv — RDF layer unit tests (client.rdf.js).
 *
 * Verifies: format detection, IRI prettification, raw KnowledgeGraph build,
 * and the N3 parser seam (with a locally installed `n3`, no browser).
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'
import { universityQuads, NS, named, quad } from './fixtures.mjs'

const rdf = loadModule('client.rdf.js')
const { ex, rdf: rdfNs, rdfs, owl } = NS

test('detectFormat picks n-triples vs n3', () => {
  assert.equal(rdf.detectFormat('<s> <p> <o> .', 'auto'), 'application/n-triples')
  assert.equal(rdf.detectFormat('@prefix : <x> .\n:a :b :c .', 'auto'), 'text/n3')
  assert.equal(rdf.detectFormat('anything', 'application/n-triples'), 'application/n-triples')
  assert.equal(rdf.detectFormat('anything', 'text/n3'), 'text/n3')
})

test('prettify maps known namespaces and falls back to the local name', () => {
  assert.equal(rdf.prettify(`${ex}alice`), 'uni:alice')
  assert.equal(rdf.prettify(`${rdfs}label`), 'rdfs:label')
  assert.equal(rdf.prettify('http://unknown.example/path/to/Thing'), 'Thing')
  assert.equal(rdf.prettify('http://www.wikidata.org/entity/Q4781'), 'wd:Q4781')
  assert.equal(rdf.prettify(''), '(blank)')
})

test('iriParts decomposes an IRI into prefix, namespace, and local name', () => {
  assert.deepEqual(rdf.iriParts('http://xmlns.com/foaf/0.1/name'),
    { iri: 'http://xmlns.com/foaf/0.1/name', prefix: 'foaf', namespace: 'http://xmlns.com/foaf/0.1/', local: 'name' })
  assert.deepEqual(rdf.iriParts('http://www.wikidata.org/entity/Q4781'),
    { iri: 'http://www.wikidata.org/entity/Q4781', prefix: 'wd', namespace: 'http://www.wikidata.org/entity/', local: 'Q4781' })

  const unknown = rdf.iriParts('http://example.com/a/b/c')
  assert.equal(unknown.prefix, null)
  assert.equal(unknown.namespace, 'http://example.com/a/b/')
  assert.equal(unknown.local, 'c')

  assert.deepEqual(rdf.iriParts(''), { iri: '', prefix: null, namespace: '', local: '' })
})

test('buildKnowledgeGraph keeps owl:sameAs identity edges (subject → object)', () => {
  assert.equal(rdf.OWL_SAMEAS, `${owl}sameAs`)
  const kg = rdf.buildKnowledgeGraph([
    quad(named(`${ex}castilla`), named(`${owl}sameAs`), named('http://www.wikidata.org/entity/Q4781')),
  ])
  const edge = kg.edges.find((e) => e.source === `${ex}castilla`)
  assert.ok(edge)
  assert.equal(edge.predicate, rdf.OWL_SAMEAS)
  assert.equal(edge.target, 'http://www.wikidata.org/entity/Q4781')
})

test('buildKnowledgeGraph separates literals into props and builds edges', () => {
  const kg = rdf.buildKnowledgeGraph(universityQuads())

  assert.equal(kg.stats.nodeCount, 13) // 4 classes + owl:Class + 3 properties + owl:ObjectProperty + 4 instances
  assert.equal(kg.stats.literalCount, 4) // Alice, Bob, Carol, "Knowledge Engineering"
  assert.ok(kg.stats.edgeCount > 0)

  // Literal props land on the subject node, not as edges.
  const alice = kg.nodes.find((n) => n.id === `${ex}alice`)
  assert.ok(alice)
  assert.ok(alice.props.some((p) => p.label === 'rdfs:label' && p.value === 'Alice'))

  // Object-property triples become edges carrying the raw predicate IRI.
  const knows = kg.edges.find((e) => e.source === `${ex}alice` && e.predicate === `${ex}knows`)
  assert.ok(knows)
  assert.equal(knows.target, `${ex}bob`)
})

test('buildKnowledgeGraph handles blank nodes and literal-predicate tolerance', () => {
  const kg = rdf.buildKnowledgeGraph([
    { subject: { termType: 'BlankNode', value: 'b0' }, predicate: { termType: 'NamedNode', value: `${ex}p` }, object: { termType: 'BlankNode', value: 'b1' } },
  ])
  assert.equal(kg.nodes.length, 2)
  assert.ok(kg.nodes.every((n) => n.kind === 'blank'))
  assert.equal(kg.edges.length, 1)
})

test('createN3RdfParser parses Turtle through an injected n3 module', async () => {
  const n3 = await import('n3')
  const parser = rdf.createN3RdfParser({ load: () => Promise.resolve(n3) })

  const ttl = [
    '@prefix : <http://example.org/uni#> .',
    '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
    ':alice a :Student ; rdfs:label "Alice" .',
  ].join('\n')

  const kg = await parser.parse(ttl, { format: 'text/n3', baseIRI: ex })
  assert.equal(kg.stats.nodeCount, 2) // Student + alice (the label is a literal prop)
  assert.ok(kg.nodes.some((n) => n.id === `${ex}alice`))
})

test('parseRdfText rejects when no parser is supplied', async () => {
  await assert.rejects(() => rdf.parseRdfText('@prefix : <x>.', 'auto', {}), /RdfParser/)
})
