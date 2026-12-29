# REQ-2 — Ontology-driven RDF graph visualization (refactor + enhancement)

## Summary

Refactor the single-file `client.js` into modular, ontology-driven layers and
add semantic exploration: ontology extraction, graph summarization, semantic
levels of detail, focus + context, semantic filtering, coordinated views, and
performance-aware rendering.

## Motivation

The baseline plugin rendered raw RDF triples as a flat node-link graph. As the
data grows, a flat view increases both computational cost and the user's
cognitive load. The goal is not to render more nodes and edges, but to surface
meaningful structure (classes, hierarchy, aggregated relationships) and let the
user navigate from an overview down to specific entities.

## Acceptance criteria

- **Modularity.** The client half is split into package-local chunks
  (`client.rdf.js`, `client.ontology.js`, `client.semantic.js`,
  `client.engine.js`) with the entry (`client.js`) as orchestration +
  presentation. ✅
- **Ontology extraction.** `buildOntology` detects classes, properties, the
  `subClassOf`/`subPropertyOf` hierarchy, and `rdf:type` instance membership. ✅
- **Graph summarization.** The overview aggregates instances into class nodes
  and instance edges into class↔class edges with counts. ✅
- **Semantic LOD.** `selectView` renders `overview` / `class` / `entity`
  levels; clicking navigates down, a breadcrumb navigates back up. ✅
- **Focus + context.** The class/entity levels show a focused neighbourhood
  with ghost neighbours that expand progressively. ✅
- **Semantic filtering.** Class, relation, and label filters narrow the view. ✅
- **Coordinated views.** Canvas + entity inspector share one per-tab store. ✅
  (The earlier class-hierarchy tree and node list were later removed from the
  editor panel.)
- **Performance-aware rendering.** Lazy chunk loading, a parse/ontology cache,
  and a degree-ranked render cap. ✅
- **Preservation.** Aggregated nodes/edges are visual abstractions; the source
  `KnowledgeGraph` is never mutated; existing v1 functionality (URL load,
  persistence, corpora) is preserved. ✅
- **Tests.** Unit tests for RDF, ontology, LOD/filtering, and rendering build +
  layout; an entry registration smoke test; an end-to-end functional test. ✅

## Design notes / constraints

- Chunks use the DSH client module system's code-splitting
  (`window.__ModuleLoader__.load({ id, chunk, factory })` +
  `require.async('./client.<name>.js')`). A chunk file must sit next to
  `client.js` and be named `client.<name>.js`.
- Pure chunks inject their heavy loaders (N3 module, sigma/graphology deps)
  from the entry, which keeps them unit-testable in Node without a browser.
- sigma@3.0.0 bundles only the `circle` node program and the `arrow`/`line`
  edge programs; class nodes are distinguished by size + count label, not by an
  unsupported node shape.
- `rdf:type` edges are treated as schema edges (rendered as `type` edges to a
  class node), never as object-relationship neighbours.
- `buildOntology` excludes meta vocabulary (`rdfs:Class`, `owl:Class`,
  `rdf:Property`, `owl:*Property`) from the domain class set.

## Testing results

`cd test && npm install && node --test` → **26 tests, 26 passing** (includes a
network functional test over the real `timbl-card.n3`, which skips cleanly
offline). Rendering lifecycle (WebGL/canvas) is not testable headlessly; it is
verified by the user in the browser after a hard refresh.

## Status

done
