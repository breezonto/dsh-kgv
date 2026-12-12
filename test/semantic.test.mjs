/**
 * dsh-kgv — semantic LOD layer unit tests (client.semantic.js).
 *
 * Verifies overview summarization, class/entity focus views, multi-hop
 * expansion, filtering, navigation, and the render cap.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'
import { universityQuads, noOntologyQuads, NS, named, quad } from './fixtures.mjs'

const rdf = loadModule('client.rdf.js')
const ontologyMod = loadModule('client.ontology.js')
const semantic = loadModule('client.semantic.js')
const { ex, rdf: rdfNs, owl } = NS

const kg = rdf.buildKnowledgeGraph(universityQuads())
const ontology = ontologyMod.buildOntology(kg)

const OVERVIEW = { level: 'overview', focusId: null, maxHops: 2, filter: {} }

test('overview aggregates instances into classes and hierarchy edges', () => {
  const view = semantic.selectView(kg, ontology, OVERVIEW)
  assert.equal(view.meta.level, 'overview')
  assert.equal(view.meta.counts.nodes, 4) // Person, Student, Professor, Course
  assert.equal(view.meta.counts.edges, 4) // 2 subClassOf + 2 aggregated relations

  const kinds = new Set(view.nodes.map((n) => n.kind))
  assert.deepEqual([...kinds], ['class'])

  const hierarchy = view.edges.filter((e) => e.kind === 'hierarchy')
  assert.equal(hierarchy.length, 2)

  const aggregates = view.edges.filter((e) => e.kind === 'aggregate')
  assert.equal(aggregates.length, 2)
  assert.ok(aggregates.every((e) => e.count === 1))
})

test('overview falls back to the raw graph when no ontology exists', () => {
  const bareKg = rdf.buildKnowledgeGraph(noOntologyQuads())
  const bareOntology = ontologyMod.buildOntology(bareKg)
  const view = semantic.selectView(bareKg, bareOntology, OVERVIEW)
  assert.equal(view.meta.rawFallback, true)
  assert.equal(view.meta.counts.nodes, 3)
  assert.equal(view.meta.counts.edges, 2)
})

test('class view shows focus class, instances, intra edges, and boundary classes', () => {
  const view = semantic.selectView(kg, ontology, { ...OVERVIEW, level: 'class', focusId: `${ex}Student` })
  assert.equal(view.meta.level, 'class')
  assert.equal(view.meta.focusId, `${ex}Student`)

  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}Student`))
  assert.ok(ids.has(`${ex}Person`)) // superclass context
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`))
  assert.ok(ids.has(`${ex}Course`)) // boundary class (bob -> cs101)

  const direct = view.edges.filter((e) => e.kind === 'direct')
  assert.equal(direct.length, 1)
  assert.equal(direct[0].source, `${ex}alice`)
  assert.equal(direct[0].target, `${ex}bob`)

  const aggregates = view.edges.filter((e) => e.kind === 'aggregate')
  assert.equal(aggregates.length, 1)
  assert.equal(aggregates[0].target, `${ex}Course`)
})

test('entity view (maxHops=1) shows 1-hop neighbours + ghost frontier', () => {
  const view = semantic.selectView(kg, ontology, { ...OVERVIEW, level: 'entity', focusId: `${ex}alice`, maxHops: 1 })
  assert.equal(view.meta.level, 'entity')

  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}alice`))
  assert.ok(ids.has(`${ex}bob`)) // 1-hop neighbour (shown)
  assert.ok(ids.has(`${ex}cs101`)) // 2-hop → ghost frontier
  assert.ok(ids.has(`${ex}Student`)) // class context

  assert.equal(view.nodes.find((n) => n.id === `${ex}bob`).kind, 'resource')
  assert.equal(view.nodes.find((n) => n.id === `${ex}cs101`).kind, 'ghost')

  const direct = view.edges.filter((e) => e.kind === 'direct')
  assert.equal(direct.length, 2)
  assert.ok(direct.some((e) => e.label === 'uni:knows'))

  assert.equal(view.edges.filter((e) => e.kind === 'type').length, 2)
})

test('graph node labels use the entity name (compact IRI), not rdfs:label', () => {
  const view = semantic.selectView(kg, ontology, { ...OVERVIEW, level: 'entity', focusId: `${ex}alice`, maxHops: 1 })
  const aliceNode = view.nodes.find((n) => n.id === `${ex}alice`)
  // rdfs:label is "Alice"; the graph should show the identifier name instead.
  assert.equal(aliceNode.label, 'uni:alice')
})

test('entity view honors maxHops for multi-hop expansion', () => {
  const view = semantic.selectView(kg, ontology, { ...OVERVIEW, level: 'entity', focusId: `${ex}alice`, maxHops: 2 })
  const ids = new Set(view.nodes.map((n) => n.id))
  assert.ok(ids.has(`${ex}cs101`)) // 2-hop neighbour now shown
  assert.ok(ids.has(`${ex}carol`)) // 3-hop → ghost frontier
  assert.equal(view.nodes.find((n) => n.id === `${ex}cs101`).kind, 'resource')
  assert.equal(view.nodes.find((n) => n.id === `${ex}carol`).kind, 'ghost')
})

test('parallel direct edges between a pair are merged into one label', () => {
  const { ex: e } = NS
  const quads = [
    quad(named(`${e}a`), named(`${e}p1`), named(`${e}b`)),
    quad(named(`${e}a`), named(`${e}p2`), named(`${e}b`)),
  ]
  const g = rdf.buildKnowledgeGraph(quads)
  const o = ontologyMod.buildOntology(g)
  const view = semantic.selectView(g, o, { ...OVERVIEW, level: 'entity', focusId: `${e}a`, maxHops: 1 })

  const direct = view.edges.filter((edge) => edge.kind === 'direct')
  assert.equal(direct.length, 1)
  assert.equal(direct[0].count, 2)
})

test('relationshipsBetween lists relationships grouped by node pair', () => {
  const rels = semantic.relationshipsBetween(kg, ontology, [`${ex}alice`, `${ex}bob`, `${ex}cs101`])
  assert.equal(rels.total, 2) // alice↔bob (knows) + bob↔cs101 (enrolledIn)
  const pair = rels.pairs.find((p) => (p.a === `${ex}bob` && p.b === `${ex}cs101`) || (p.a === `${ex}cs101` && p.b === `${ex}bob`))
  assert.ok(pair)
  assert.equal(pair.count, 1)
  assert.equal(pair.relations[0].label, 'uni:enrolledIn')
})

test('relationshipsBetween counts parallel predicates and excludes rdf:type', () => {
  const { ex: e, rdf: rdfNs } = NS
  const quads = [
    quad(named(`${e}a`), named(`${rdfNs}type`), named(`${e}Class`)),
    quad(named(`${e}a`), named(`${e}p1`), named(`${e}b`)),
    quad(named(`${e}a`), named(`${e}p2`), named(`${e}b`)),
  ]
  const g = rdf.buildKnowledgeGraph(quads)
  const o = ontologyMod.buildOntology(g)
  const rels = semantic.relationshipsBetween(g, o, [`${e}a`, `${e}b`])
  assert.equal(rels.total, 2)
  assert.equal(rels.pairs.length, 1)
  assert.equal(rels.pairs[0].count, 2)
  assert.deepEqual(rels.pairs[0].relations.map((r) => r.label).sort(), ['uni:p1', 'uni:p2'])
})

test('advanceFocus navigates class → entity → expands ghost (bumps hops)', () => {
  const classNode = { id: `${ex}Student`, kind: 'class' }
  assert.deepEqual(semantic.advanceFocus(kg, ontology, OVERVIEW, classNode), {
    level: 'class', focusId: `${ex}Student`, maxHops: 2, filter: {},
  })

  const entityNode = { id: `${ex}alice`, kind: 'resource' }
  assert.deepEqual(semantic.advanceFocus(kg, ontology, OVERVIEW, entityNode), {
    level: 'entity', focusId: `${ex}alice`, maxHops: 2, filter: {},
  })

  const state = { level: 'entity', focusId: `${ex}alice`, maxHops: 1, filter: {} }
  const ghostNode = { id: `${ex}bob`, kind: 'ghost' }
  assert.deepEqual(semantic.advanceFocus(kg, ontology, state, ghostNode), {
    level: 'entity', focusId: `${ex}alice`, maxHops: 2, filter: {},
  })
})

test('goUp moves entity → class → overview', () => {
  const entity = { level: 'entity', focusId: `${ex}alice`, maxHops: 2, filter: {} }
  assert.deepEqual(semantic.goUp(kg, ontology, entity), {
    level: 'class', focusId: `${ex}Student`, maxHops: 2, filter: {},
  })
  const cls = { level: 'class', focusId: `${ex}Student`, maxHops: 2, filter: {} }
  assert.deepEqual(semantic.goUp(kg, ontology, cls), {
    level: 'overview', focusId: null, maxHops: 2, filter: {},
  })
})

test('applyFilter narrows by class and by text', () => {
  const overview = semantic.selectView(kg, ontology, OVERVIEW)
  const byClass = semantic.applyFilter(overview, { classes: [`${ex}Student`], relations: [], text: '' }, ontology)
  assert.equal(byClass.nodes.length, 1)
  assert.equal(byClass.nodes[0].id, `${ex}Student`)
  assert.equal(byClass.edges.length, 0)

  const entity = semantic.selectView(kg, ontology, { ...OVERVIEW, level: 'entity', focusId: `${ex}alice`, maxHops: 1 })
  const byText = semantic.applyFilter(entity, { classes: [], relations: [], text: 'ali' }, ontology)
  assert.deepEqual(byText.nodes.map((n) => n.id), [`${ex}alice`])
})

test('breadcrumb reflects the current LOD path', () => {
  const crumbs = semantic.breadcrumb(kg, ontology, { level: 'entity', focusId: `${ex}alice`, maxHops: 2, filter: {} })
  assert.equal(crumbs.length, 3)
  assert.equal(crumbs[0].level, 'overview')
  assert.equal(crumbs[1].level, 'class')
  assert.equal(crumbs[1].id, `${ex}Student`)
  assert.equal(crumbs[2].level, 'entity')
  assert.equal(crumbs[2].id, `${ex}alice`)
  // Breadcrumb uses the entity name (compact IRI), not rdfs:label.
  assert.equal(crumbs[1].label, 'uni:Student')
  assert.equal(crumbs[2].label, 'uni:alice')
})

test('render cap keeps the focus node and truncates large views', () => {
  const { ex: e } = NS
  const N = 600
  const quads = [
    quad(named(`${e}Node`), named(`${rdfNs}type`), named(`${owl}Class`)),
    quad(named(`${e}center`), named(`${rdfNs}type`), named(`${e}Node`)),
  ]
  for (let i = 0; i < N; i += 1) quads.push(quad(named(`${e}center`), named(`${e}links`), named(`${e}n${i}`)))

  const bigKg = rdf.buildKnowledgeGraph(quads)
  const bigOntology = ontologyMod.buildOntology(bigKg)
  const view = semantic.selectView(bigKg, bigOntology, { ...OVERVIEW, level: 'entity', focusId: `${e}center` }, { maxNodes: 100 })

  assert.equal(view.meta.truncated, true)
  assert.ok(view.nodes.length <= 100)
  assert.ok(view.nodes.some((n) => n.id === `${e}center`))
})

test('ontologySummary caps the classes list for very large ontologies', () => {
  const { ex: e } = NS
  const N = 1005
  const quads = []
  for (let i = 0; i < N; i += 1) quads.push(quad(named(`${e}C${i}`), named(`${rdfNs}type`), named(`${owl}Class`)))

  const bigKg = rdf.buildKnowledgeGraph(quads)
  const bigOntology = ontologyMod.buildOntology(bigKg)
  const summary = semantic.ontologySummary(bigOntology)

  assert.equal(bigOntology.stats.classCount, N)
  assert.equal(summary.truncatedClasses, true)
  assert.equal(summary.classes.length, 1000)
  // The full total is preserved on `stats`, not on the truncated list.
  assert.equal(summary.stats.classCount, N)
})
