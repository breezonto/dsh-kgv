/**
 * dsh-kgv — rendering layer unit tests (client.engine.js).
 *
 * Verifies the graphology build + layout primitives headlessly (no browser,
 * no WebGL) using locally installed graphology + forceatlas2.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'
import { universityQuads } from './fixtures.mjs'

const engine = loadModule('client.engine.js')
const rdf = loadModule('client.rdf.js')
const ontologyMod = loadModule('client.ontology.js')
const semantic = loadModule('client.semantic.js')

const graphologyPkg = await import('graphology')
const MultiDirectedGraph = graphologyPkg.MultiDirectedGraph ?? graphologyPkg.default?.MultiDirectedGraph
const fa2mod = await import('graphology-layout-forceatlas2')
const forceAtlas2 = fa2mod.default ?? fa2mod

const kg = rdf.buildKnowledgeGraph(universityQuads())
const ontology = ontologyMod.buildOntology(kg)
const view = semantic.selectView(kg, ontology, { level: 'overview', focusId: null, maxHops: 2, filter: {} })
const palette = engine.palette() // falls back to defaults without a DOM

test('buildGraphology maps the semantic view onto graphology', () => {
  const g = engine.buildGraphology(view, { MultiDirectedGraph }, palette)
  assert.equal(g.order, 4) // four classes
  assert.equal(g.size, 4) // two subClassOf + two aggregated

  g.forEachNode((id, attrs) => {
    assert.equal(attrs.kind, 'class')
    assert.equal(attrs.type, 'circle')
    assert.equal(attrs.color, palette.class)
    assert.equal(attrs.pillColor, attrs.color)
  })

  // Only sigma@3.0.0 programs are `circle` (nodes) and `arrow`/`line` (edges);
  // hierarchy + aggregate edges both use `line`.
  g.forEachEdge((id, attrs) => {
    assert.equal(attrs.type, 'line')
  })
})

test('layoutGraph yields finite positions and falls back safely', () => {
  const g = engine.buildGraphology(view, { MultiDirectedGraph }, palette)
  engine.layoutGraph(g, { forceAtlas2 }, { iterations: 20 })

  let finite = true
  let count = 0
  g.forEachNode((id, attrs) => {
    count += 1
    if (!Number.isFinite(attrs.x) || !Number.isFinite(attrs.y)) finite = false
  })
  assert.equal(count, 4)
  assert.equal(finite, true)
})

test('layoutGraph tolerates a missing forceAtlas2 by keeping the circular seed', () => {
  const g = engine.buildGraphology(view, { MultiDirectedGraph }, palette)
  engine.layoutGraph(g, { forceAtlas2: undefined }, { iterations: 10 })
  let finite = true
  g.forEachNode((id, attrs) => {
    if (!Number.isFinite(attrs.x) || !Number.isFinite(attrs.y)) finite = false
  })
  assert.equal(finite, true)
})

test('normalizeNodeColors merges valid overrides onto fixed defaults', () => {
  assert.equal(engine.normalizeNodeColors().resource, '#a855f7')
  const merged = engine.normalizeNodeColors({ resource: '#ff00ff', class: 'not-a-color', blank: '#123abc' })
  assert.equal(merged.resource, '#ff00ff')
  assert.equal(merged.blank, '#123abc')
  assert.equal(merged.class, engine.DEFAULT_NODE_COLORS.class) // invalid → default
  assert.equal(merged.ghost, engine.DEFAULT_NODE_COLORS.ghost)
})

test('normalizeEdgeColors merges valid overrides onto fixed defaults', () => {
  assert.equal(engine.normalizeEdgeColors().edge, '#b9c4d6')
  const merged = engine.normalizeEdgeColors({ edge: '#00ff00', aggregate: 'bad', typeEdge: '#112233' })
  assert.equal(merged.edge, '#00ff00')
  assert.equal(merged.typeEdge, '#112233')
  assert.equal(merged.aggregate, engine.DEFAULT_EDGE_COLORS.aggregate) // invalid → default
  assert.equal(merged.hierarchy, engine.DEFAULT_EDGE_COLORS.hierarchy)
})
