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
  assert.equal(merged.cluster, '#38bdf8') // new slicing aggregate kind
})

test('normalizeEdgeColors merges valid overrides onto fixed defaults', () => {
  assert.equal(engine.normalizeEdgeColors().edge, '#b9c4d6')
  const merged = engine.normalizeEdgeColors({ edge: '#00ff00', aggregate: 'bad', typeEdge: '#112233' })
  assert.equal(merged.edge, '#00ff00')
  assert.equal(merged.typeEdge, '#112233')
  assert.equal(merged.aggregate, engine.DEFAULT_EDGE_COLORS.aggregate) // invalid → default
  assert.equal(merged.hierarchy, engine.DEFAULT_EDGE_COLORS.hierarchy)
  assert.equal(merged.axiom, '#fbbf24')
  assert.equal(merged.shape, '#34d399')
})

test('nodeAttrs and edgeAttrs cover the slicing cluster/axiom/shape kinds', () => {
  const c = engine.palette()
  const cluster = engine.nodeAttrs({ id: 'c', label: 'X', kind: 'cluster', hiddenCount: 25 }, 0, c)
  assert.equal(cluster.kind, 'cluster')
  assert.equal(cluster.color, c.cluster)
  assert.equal(cluster.type, 'circle')
  assert.ok(cluster.size >= 13)

  const axiom = engine.edgeAttrs({ kind: 'axiom', label: 'owl:equivalentClass' }, c)
  assert.equal(axiom.kind, 'axiom')
  assert.equal(axiom.color, c.axiom)

  const shape = engine.edgeAttrs({ kind: 'shape', label: 'target' }, c)
  assert.equal(shape.kind, 'shape')
  assert.equal(shape.color, c.shape)
})

test('layoutGraph preserves seeded/fixed node positions', () => {
  const g = engine.buildGraphology(view, { MultiDirectedGraph }, palette)
  const seed = new Map([['http://example.org/uni#Person', { x: 111, y: 222 }]])
  engine.layoutGraph(g, { forceAtlas2 }, { iterations: 10, seed, fixed: new Set(seed.keys()) })
  assert.equal(g.getNodeAttribute('http://example.org/uni#Person', 'x'), 111)
  assert.equal(g.getNodeAttribute('http://example.org/uni#Person', 'y'), 222)
})

test('palette resolves theme label tokens with dark-theme fallbacks (no DOM)', () => {
  // `readToken` has no `document` in Node, so it returns the light-on-dark
  // fallbacks; the browser resolves the live `--dsw-alias-label-*` tokens.
  const p = engine.palette()
  assert.equal(p.label, '#e8edf5')
  assert.equal(p.muted, '#94a3b8')
})

// --- Label collision-avoidance geometry -------------------------------------

test('rectOverlapsCircle detects circle/rect intersection', () => {
  const box = { x0: 0, y0: 0, x1: 10, y1: 10 }
  assert.equal(engine.rectOverlapsCircle(box, 5, 5, 3), true)   // center inside
  assert.equal(engine.rectOverlapsCircle(box, 30, 30, 3), false) // far away
  assert.equal(engine.rectOverlapsCircle(box, 5, 12, 3), true)   // just outside the edge
  assert.equal(engine.rectOverlapsCircle(box, 5, 15, 3), false)  // beyond the radius
})

test('rectOverlapsRect detects AABB overlap (touching is not overlap)', () => {
  const a = { x0: 0, y0: 0, x1: 10, y1: 10 }
  assert.equal(engine.rectOverlapsRect(a, { x0: 5, y0: 5, x1: 15, y1: 15 }), true)
  assert.equal(engine.rectOverlapsRect(a, { x0: 10, y0: 0, x1: 20, y1: 10 }), false) // shares an edge
  assert.equal(engine.rectOverlapsRect(a, { x0: 20, y0: 20, x1: 30, y1: 30 }), false)
})

test('labelAnchorCandidates prefers right and offers 8 fallback anchors', () => {
  const anchors = engine.labelAnchorCandidates({ x: 0, y: 0, r: 5 }, 10, 4, 4)
  assert.equal(anchors.length, 8)
  assert.deepEqual(anchors[0], { ax: 9, ay: 0 })                 // right, first
  assert.deepEqual(anchors[1], { ax: -5, ay: -13 })              // top
  assert.deepEqual(anchors[2], { ax: -19, ay: 0 })               // left
  assert.deepEqual(anchors[3], { ax: -5, ay: 13 })               // bottom
})

test('chooseLabelAnchor keeps the default right anchor when nothing collides', () => {
  const candidates = engine.labelAnchorCandidates({ x: 0, y: 0, r: 5 }, 10, 4, 4)
  const { anchor, box } = engine.chooseLabelAnchor(candidates, 10, 4, 2, [], [])
  assert.deepEqual(anchor, { ax: 9, ay: 0 })
  assert.equal(box.x0 < box.x1 && box.y0 < box.y1, true)
})

test('chooseLabelAnchor translates away from an obstructing node', () => {
  const candidates = engine.labelAnchorCandidates({ x: 0, y: 0, r: 5 }, 10, 4, 4)
  // A node sits directly to the right, overlapping the default label box.
  const obstacle = [{ x: 20, y: 0, r: 8 }]
  const { anchor } = engine.chooseLabelAnchor(candidates, 10, 4, 2, obstacle, [])
  assert.deepEqual(anchor, { ax: -5, ay: -13 }) // moved above (top candidate)
})

test('chooseLabelAnchor avoids an already-placed label', () => {
  const candidates = engine.labelAnchorCandidates({ x: 0, y: 0, r: 5 }, 10, 4, 4)
  // A previously placed label occupies the default (right) slot only.
  const taken = [{ x0: 8, y0: -3, x1: 20, y1: 3 }]
  const { anchor } = engine.chooseLabelAnchor(candidates, 10, 4, 2, [], taken)
  assert.deepEqual(anchor, { ax: -5, ay: -13 }) // moved above (top candidate)
})

test('chooseLabelAnchor falls back to the right anchor when every candidate is blocked', () => {
  const candidates = engine.labelAnchorCandidates({ x: 0, y: 0, r: 5 }, 10, 4, 4)
  const hugeObstacle = [{ x: 0, y: 0, r: 1000 }]
  const { anchor } = engine.chooseLabelAnchor(candidates, 10, 4, 2, hugeObstacle, [])
  assert.deepEqual(anchor, { ax: 9, ay: 0 }) // primary anchor, still drawn
})
