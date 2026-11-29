/**
 * dsh-kgv — end-to-end functional test over real RDF from the web.
 *
 * timbl-card.n3 → n3 parse → raw KnowledgeGraph → ontology → semantic LOD →
 * graphology build + layout. Skips cleanly when the network is unavailable.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'

const rdf = loadModule('client.rdf.js')
const ontologyMod = loadModule('client.ontology.js')
const semantic = loadModule('client.semantic.js')
const engine = loadModule('client.engine.js')

test('timbl-card → ontology → LOD → layout (end-to-end)', async (t) => {
  const n3 = await import('n3')

  let text
  try {
    const response = await fetch(rdf.DEFAULT_RDF_URL)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    text = await response.text()
  } catch (error) {
    t.skip(`network unavailable: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  const parser = rdf.createN3RdfParser({ load: () => Promise.resolve(n3) })
  const kg = await parser.parse(text, { format: 'auto', baseIRI: rdf.DEFAULT_RDF_URL })
  assert.ok(kg.stats.nodeCount > 0, 'timbl-card should parse to a non-empty graph')

  const ontology = ontologyMod.buildOntology(kg)
  assert.ok(ontology.stats.classCount > 0, 'timbl-card should yield FOAF classes')
  assert.ok([...ontology.classIds].some((id) => id.endsWith('foaf/0.1/Person')), 'foaf:Person should be a detected class')

  const view = semantic.selectView(kg, ontology, { level: 'overview', focusId: null, expandedIds: [], filter: {} })
  assert.ok(view.nodes.length > 0)

  const graphologyPkg = await import('graphology')
  const MultiDirectedGraph = graphologyPkg.MultiDirectedGraph ?? graphologyPkg.default?.MultiDirectedGraph
  const fa2mod = await import('graphology-layout-forceatlas2')
  const forceAtlas2 = fa2mod.default ?? fa2mod

  const g = engine.buildGraphology(view, { MultiDirectedGraph }, engine.palette())
  engine.layoutGraph(g, { forceAtlas2 }, { iterations: 20 })

  let finite = true
  g.forEachNode((id, attrs) => {
    if (!Number.isFinite(attrs.x) || !Number.isFinite(attrs.y)) finite = false
  })
  assert.equal(finite, true)

  // Smoke the class-level drill on the first detected class.
  const firstClass = [...ontology.classIds][0]
  const classView = semantic.selectView(kg, ontology, { level: 'class', focusId: firstClass, expandedIds: [], filter: {} })
  assert.equal(classView.meta.level, 'class')
  assert.ok(classView.nodes.some((n) => n.id === firstClass && n.isFocus === true))
})
