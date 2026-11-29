# REQ-1 — sigma.js renderer behind a portable engine interface

## Summary

Render the knowledge graph with sigma.js, but only through a
`KnowledgeGraphEngine` interface so the visualization library can be migrated
later without touching the React view.

## Motivation

The task explicitly asks not to write the knowledge-graph visualization
algorithm from scratch, and to design interfaces that can adapt to multiple
visualization/management implementations. Locking the canvas to sigma.js would
make migration expensive; a small interface makes it a one-file change.

## Acceptance criteria

- `KnowledgeGraphCanvas` never references sigma.js; it calls
  `KG_ENGINE_REGISTRY.sigma(...)` and uses the returned engine shape.
- The engine shape is `{ render(graph), fit(), destroy() }`.
- `createSigmaEngine` builds a `MultiDirectedGraph`, lays it out, constructs
  `Sigma`, and cleans up with `sigma.kill()`.
- Hover and click highlight a node's neighborhood via `nodeReducer` /
  `edgeReducer`.
- The `KnowledgeGraph` model carries no layout coordinates.

## Design notes / constraints

- **sigma.js v3 requires graphology** — the adapter imports both and builds a
  `MultiDirectedGraph` (RDF allows parallel predicates).
- **Layout** — a deterministic circular seed guarantees renderable positions;
  `graphology-layout-forceatlas2` refines them and falls back to circular on
  error.
- **Theme colors** — `readToken()` resolves `--dsw-alias-*` to concrete values
  because sigma's WebGL/canvas renderers cannot read CSS custom properties.
- **Resize** — a `ResizeObserver` on the container calls `sigma.resize()` so the
  camera stays correct when the panel is resized.

## Status

done (as of `REQ-2` the adapter lives in the `client.engine.js` chunk; the
`KnowledgeGraphEngine` seam and the `{ render, fit, destroy }` shape are
unchanged, and `render` now takes a semantic `RenderView` rather than a raw
`KnowledgeGraph`).
