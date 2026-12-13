/**
 * dsh-kgv — slicing engine unit tests (client.slicing.js).
 *
 * Verifies the six composable strategies (semantic, structural, summarize,
 * SPARQL, SHACL, OWL) plus in-place cluster expansion, over the shared
 * university fixture and small purpose-built fixtures.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'
import { universityQuads, NS, named, literal, quad } from './fixtures.mjs'

const rdf = loadModule('client.rdf.js')
const ontologyMod = loadModule('client.ontology.js')
const slicing = loadModule('client.slicing.js')
const { ex, rdf: rdfNs, rdfs, owl } = NS
const SH = 'http://www.w3.org/ns/shacl#'

const kg = rdf.buildKnowledgeGraph(universityQuads())
const ontology = ontologyMod.buildOntology(kg)

test('buildKnowledgeGraph records named graphs, namespaces, and compact quads', () => {
  const g = rdf.buildKnowledgeGraph([
    { subject: named(`${ex}a`), predicate: named(`${ex}p`), object: named(`${ex}b`), graph: named('http://example.org/g1') },
    { subject: named(`${ex}a`), predicate: named(`${ex}label`), object: literal('A') },
  ])
  assert.ok(g.namedGraphs.has('http://example.org/g1'))
  assert.equal(g.edges[0].graph, 'http://example.org/g1')
  assert.ok(g.namespaces.has('http://example.org/uni#'))
  const literalQuad = g.quads.find((q) => q.literal === true)
  assert.ok(literalQuad)
  assert.equal(literalQuad.o, 'A')
  assert.equal(g.stats.namedGraphCount, 1)
})

test('semantic slice filters edges by class', () => {
  const view = slicing.semanticSlice(kg, ontology, { classes: [`${ex}Student`] })
  assert.equal(view.meta.strategy, 'semantic')
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`))
  assert.ok(ids.has(`${ex}cs101`)) // bob → cs101 (Student → Course)
  assert.ok(!ids.has(`${ex}carol`)) // teaches excluded
  assert.equal(view.edges.filter((e) => e.kind === 'direct').length, 2)
})

test('semantic slice groups entities by class', () => {
  const view = slicing.semanticSlice(kg, ontology, { groupBy: 'class' })
  const classNodes = view.nodes.filter((n) => n.kind === 'class')
  assert.deepEqual(classNodes.map((n) => n.id).sort(), [`${ex}Course`, `${ex}Professor`, `${ex}Student`].sort())
  assert.equal(view.edges.filter((e) => e.kind === 'aggregate').length, 2)
})

test('semantic slice groups entities by namespace', () => {
  const quads = [
    quad(named(`${ex}a`), named(`${ex}links`), named('http://other.example/b')),
    quad(named('http://other.example/b'), named(`${ex}links`), named('http://other.example/c')),
  ]
  const g = rdf.buildKnowledgeGraph(quads)
  const o = ontologyMod.buildOntology(g)
  const view = slicing.semanticSlice(g, o, { groupBy: 'namespace' })
  assert.equal(view.nodes.length, 2)
  assert.ok(view.nodes.every((n) => n.kind === 'cluster'))
})

test('semantic slice filters by predicate', () => {
  const view = slicing.semanticSlice(kg, ontology, { predicates: [`${ex}knows`] })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`))
  assert.ok(!ids.has(`${ex}cs101`))
})

test('structural slice shows the focus neighbourhood + a hidden cluster', () => {
  const view = slicing.structuralSlice(kg, ontology, { focusId: `${ex}alice`, depth: 1 })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`))
  const hidden = view.nodes.find((n) => n.kind === 'cluster')
  assert.ok(hidden)
  assert.ok(hidden.members.includes(`${ex}cs101`))
})

test('structural slice honors a node budget', () => {
  const view = slicing.structuralSlice(kg, ontology, { focusId: `${ex}alice`, depth: 2, nodeBudget: 1 })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(!ids.has(`${ex}bob`))
  const hidden = view.nodes.find((n) => n.kind === 'cluster')
  assert.ok(hidden)
  assert.ok(hidden.members.includes(`${ex}bob`))
})

test('structural slice applies per-predicate expansion limits', () => {
  const view = slicing.structuralSlice(kg, ontology, { focusId: `${ex}alice`, depth: 1, predicateLimits: { [`${ex}knows`]: 0 } })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(!ids.has(`${ex}bob`))
  const hidden = view.nodes.find((n) => n.kind === 'cluster')
  assert.ok(hidden)
  assert.ok(hidden.members.includes(`${ex}bob`))
})

test('summarize groups entities by semantic type signature', () => {
  const view = slicing.summarizeSlice(kg, ontology, { groupBy: 'type' })
  assert.equal(view.meta.strategy, 'summarize')
  const clusters = view.nodes.filter((n) => n.kind === 'cluster')
  const student = clusters.find((n) => n.members.includes(`${ex}alice`))
  assert.ok(student)
  assert.equal(student.hiddenCount, 2) // alice + bob
  assert.equal(view.edges.filter((e) => e.kind === 'aggregate').length, 2)
})

test('SPARQL slice returns entities matched by a basic graph pattern', () => {
  const query = `PREFIX uni: <${ex}> SELECT ?a ?b WHERE { ?a uni:knows ?b }`
  const view = slicing.sparqlSlice(kg, ontology, { query })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`))
  assert.ok(!ids.has(`${ex}cs101`))
  assert.equal(view.edges.filter((e) => e.kind === 'direct').length, 1)
})

test('SPARQL slice supports FILTER regex and LIMIT', () => {
  const query = `SELECT ?a ?b WHERE { ?a <${ex}knows> ?b FILTER regex(?a, "alice") } LIMIT 5`
  const view = slicing.sparqlSlice(kg, ontology, { query })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
})

test('parseSparqlSelect parses a basic SELECT with a prefix', () => {
  const parsed = slicing.parseSparqlSelect(`PREFIX uni: <${ex}> SELECT ?a ?b WHERE { ?a uni:knows ?b . } LIMIT 10`)
  assert.deepEqual(parsed.variables, ['a', 'b'])
  assert.equal(parsed.patterns.length, 1)
  assert.equal(parsed.limit, 10)
})

test('SHACL slice detects shapes, resolves targets, and emits shape units', () => {
  const quads = [
    quad(named(`${ex}Student`), named(`${rdfNs}type`), named(`${owl}Class`)),
    quad(named(`${ex}alice`), named(`${rdfNs}type`), named(`${ex}Student`)),
    quad(named(`${ex}bob`), named(`${rdfNs}type`), named(`${ex}Student`)),
    quad(named(`${ex}PersonShape`), named(`${rdfNs}type`), named(`${SH}NodeShape`)),
    quad(named(`${ex}PersonShape`), named(`${SH}targetClass`), named(`${ex}Student`)),
    quad(named(`${ex}PersonShape`), named(`${SH}name`), literal('Person shape')),
  ]
  const g = rdf.buildKnowledgeGraph(quads)
  const o = ontologyMod.buildOntology(g)
  const shapes = slicing.detectShapes(g, o)
  assert.equal(shapes.size, 1)
  const view = slicing.shaclSlice(g, o, {})
  const cluster = view.nodes.find((n) => n.kind === 'cluster')
  assert.ok(cluster)
  assert.equal(cluster.hiddenCount, 2)
  assert.ok(cluster.members.includes(`${ex}alice`))
  assert.ok(cluster.label.includes('Person shape'))
  assert.equal(view.edges.filter((e) => e.kind === 'shape').length, 2)
})

test('OWL slice groups class axioms into semantic units', () => {
  const quads = [
    quad(named(`${ex}A`), named(`${rdfNs}type`), named(`${owl}Class`)),
    quad(named(`${ex}B`), named(`${rdfNs}type`), named(`${owl}Class`)),
    quad(named(`${ex}A`), named(`${owl}equivalentClass`), named(`${ex}B`)),
  ]
  const g = rdf.buildKnowledgeGraph(quads)
  const o = ontologyMod.buildOntology(g)
  const view = slicing.owlSlice(g, o, {})
  const cluster = view.nodes.find((n) => n.kind === 'cluster')
  assert.ok(cluster)
  assert.equal(cluster.hiddenCount, 2)
  assert.ok(cluster.members.includes(`${ex}A`) && cluster.members.includes(`${ex}B`))
  assert.equal(view.edges.filter((e) => e.kind === 'axiom').length, 2)
})

test('OWL slice flattens an RDF list for property chains', () => {
  const quads = [
    quad(named(`${ex}p`), named(`${owl}propertyChainAxiom`), named(`${ex}list`)),
    quad(named(`${ex}list`), named(`${rdfNs}first`), named(`${ex}p1`)),
    quad(named(`${ex}list`), named(`${rdfNs}rest`), named(`${ex}list2`)),
    quad(named(`${ex}list2`), named(`${rdfNs}first`), named(`${ex}p2`)),
    quad(named(`${ex}list2`), named(`${rdfNs}rest`), named(`${rdfNs}nil`)),
  ]
  const g = rdf.buildKnowledgeGraph(quads)
  const o = ontologyMod.buildOntology(g)
  assert.deepEqual(slicing.listItems(g, `${ex}list`), [`${ex}p1`, `${ex}p2`])
  const view = slicing.owlSlice(g, o, {})
  const cluster = view.nodes.find((n) => n.kind === 'cluster')
  assert.ok(cluster)
  assert.ok(cluster.members.includes(`${ex}p`) && cluster.members.includes(`${ex}p1`) && cluster.members.includes(`${ex}p2`))
})

test('expandSlice reveals a cluster\'s members in place', () => {
  const view = slicing.summarizeSlice(kg, ontology, { groupBy: 'type' })
  const cluster = view.nodes.find((n) => n.kind === 'cluster' && n.members.includes(`${ex}alice`))
  assert.ok(cluster)
  const expanded = slicing.expandSlice(kg, ontology, view, cluster, {})
  const ids = new Set(expanded.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`))
  assert.ok(!ids.has(cluster.id))
})

test('unknown slice strategy throws', () => {
  assert.throws(() => slicing.slice(kg, ontology, { strategy: 'nope' }), /unknown slice strategy/)
})

test('structural slice with no focus returns an empty view', () => {
  const view = slicing.structuralSlice(kg, ontology, {})
  assert.equal(view.nodes.length, 0)
  assert.equal(view.meta.strategy, 'structural')
})
