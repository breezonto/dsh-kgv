# REQ-6 — Large-scale graph slicing engine (multi-resolution exploration)

## Summary

Introduce a semantics-aware, multi-resolution **graph slicing engine** so large
RDF graphs (`Turtle / N-Triples / N3 / RDF-XML`, i.e. `.ttl`, `.nt`, `.n3`,
`.rdf`, `.owl`) can be explored through manageable, semantically coherent
subgraphs instead of rendering the whole graph. Each slicing strategy is an
independent, composable pure module; aggregated "cluster" nodes expand in place
while preserving the existing layout.

## Motivation

The plugin's flat overview degrades as datasets grow: rendering thousands of
nodes/edges is both computationally expensive and cognitively unreadable. The
existing LOD (overview/class/entity) helps, but it is fixed to the ontology
hierarchy. Users need to slice by *semantics* (class, predicate, namespace,
named graph), by *structure* (entity neighbourhood with budgets and
per-predicate limits), by *summaries* (signature clustering), by *queries*
(SPARQL), by *constraints* (SHACL shapes), and by *logic* (OWL axioms), and then
expand abstract groups progressively.

## Acceptance criteria

- **Composable strategies.** A new pure chunk `client.slicing.js` registers
  `semantic`, `structural`, `summarize`, `sparql`, `shacl`, and `owl` strategies
  in `SLICE_STRATEGY_REGISTRY`; `slice(kg, ontology, request)` dispatches on
  `request.strategy`. ✅
- **Semantic slicing.** Filter/group entities by class, predicate, namespace,
  and named graph; group nodes are expandable clusters (or class nodes for
  class grouping) connected by counted aggregate edges. ✅
- **Structural slicing.** Entity-centred breadth-first neighbourhood with
  `depth`, a `nodeBudget`, and per-predicate expansion limits
  (`predicateLimits`); over-budget/over-limit neighbours become hidden clusters. ✅
- **Hierarchical summarization.** Group entities by semantic (type), structural
  (predicate role), or combined signatures into clusters, with a `maxClusters`
  cap. ✅
- **Query-based slicing.** A SPARQL `SELECT` subset (basic graph patterns with
  `.`/`;`/`,`, `PREFIX`, `FILTER regex/equality`, `LIMIT`/`OFFSET`) returns the
  induced subgraph of matched entities. ✅
- **SHACL-based slicing.** Detect `sh:NodeShape`/`sh:PropertyShape` definitions,
  resolve `sh:targetClass`/`targetNode`/`targetSubjectsOf`/`targetObjectsOf`
  targets (with RDF-list path flattening), and emit shape units + target edges. ✅
- **OWL-aware visualization.** `owl:equivalentClass`/`disjointWith`/
  `equivalentProperty`/`inverseOf`/`propertyChainAxiom` and
  `owl:Restriction` (some/all/hasValue/cardinality) render as semantic "axiom"
  units instead of fragmented reification triples. ✅
- **Interactive expansion.** Cluster nodes carry `members` + `hiddenCount`;
  `expandSlice` replaces a cluster with its members in place, and the engine
  re-renders with position seeding (`seed`/`fixed`) so the rest of the layout is
  preserved. ✅
- **Backend lazy loading + caching.** A Host route `/api/kgv-source/fetch`
  fetches an RDF document server-side (no CORS limitation) and caches the raw
  text to `~/.dsh/kgv-source-cache` (`src/source-cache.js`, unit-tested). ✅
- **Tests.** `test/slicing.test.mjs` + `test/source-cache.test.mjs` and engine
  extensions (84/84 passing). ✅

## Design notes / constraints

- The slicing engine produces the **same `RenderView` shape** (`nodes` with
  `kind`, `edges` with `kind`, `meta`) as the LOD layer, so `client.engine.js`
  renders slices with no special casing. New kinds: node `cluster`; edge
  `axiom`/`shape` (all mapped to the `circle`/`line`/`arrow` programs that
  sigma@3.0.0 ships).
- The engine keeps the raw triple store on the `KnowledgeGraph` as `quads`
  (`{ s, p, o, g, literal }`), plus `namedGraphs` and `namespaces`, enabling
  query/SHACL slicing and named-graph grouping without a second parse.
- Schema predicates (`rdf:type`, `rdfs:subClassOf/domain/range`, OWL axioms)
  are excluded from ABox object-edge traversal so slicing operates on real
  relationships, not vocabulary structure.
- **SPARQL is a documented subset**: BGP joins, `PREFIX`, `FILTER regex/equality`,
  `LIMIT`/`OFFSET` only. `OPTIONAL`/`UNION`/aggregates are out of scope for now.
- Slicing runs in the browser after parse (pure, no DOM, no dynamic `import()`),
  so it is also portable to a Host service; the Host currently contributes
  source fetch + cache.

## Status

done
