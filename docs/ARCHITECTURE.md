# dsh-kgv — Architecture

## Overview

dsh-kgv is a **dependent bundle** of `dsh-plaza`. It contributes a data view on
both sides, the same way `dsh-babylon` does. The browser half is split into
**package-local chunks** (the DSH client module system's code-splitting
mechanism) so each concern is a pure, unit-testable module. The client-side
sources live under `src/` (the host entry `index.js` stays at the package
root); the chunk *registration names* below are `client.*.js`, which must sit
next to the entry `src/client.js`.

```
browser                                          Host process
┌──────────────────────────────────────────┐     ┌──────────────────────────────────┐
│ client.js  (entry)                       │     │ index.js                          │
│   per-tab store + React canvas/editor    │     │   plaza.registerProvider({        │
│   └─ require.async('./client.config.js') │     │                                   │
│   └─ require.async('./client.rdf.js')    │     │     id: 'kgv',                    │
│   └─ require.async('./client.ontology.js')     │     label, description,           │
│   └─ require.async('./client.semantic.js')     │     transform: kgvTransform,      │
│   └─ require.async('./client.engine.js') │     │   })                              │
│                                          │     └──────────────────────────────────┘
│   plazaClient.register({ id:'kgv',       │
│     label, canvas, editor })             │
└──────────────────────────────────────────┘
```

## Data pipeline (the ontology-driven layers)

```
RDF text (URL or in-memory)
   │  client.rdf.js        createN3RdfParser → buildKnowledgeGraph
   ▼
KnowledgeGraph { nodes, edges, stats, entities, relations }   ← layer 1
   │  client.ontology.js   buildOntology
   ▼
Ontology { classIds, propertyIds, classOf, instancesOf,        ← layer 2
           subclassOf/superclassOf, domainOf, rangeOf, labels, stats }
   │  client.semantic.js   selectView(state) → overview / class / entity
   ▼
RenderView { nodes (kind: class|resource|blank|ghost),          ← layer 3
             edges (kind: direct|aggregate|hierarchy|type), meta }
   │  client.engine.js     buildGraphology + layoutGraph + Sigma
   ▼
graphology MultiDirectedGraph → sigma.js WebGL/canvas           ← layer 4
```

Aggregated nodes (classes) and edges (class↔class) are **visual abstractions**:
`buildOntology` and `selectView` never mutate the source `KnowledgeGraph`.

## Module boundaries

### `client.config.js` — imported configuration

- `parseConfigDocument(document, { baseDir })` normalizes a JSON configuration
  imported through the Plaza header **Open** button. It accepts a direct configuration
  (`metadata` + RDF URL, with optional format and server-load fields) or a
  Plaza-saved envelope whose `data` object is the provider record.
- URLs may be `url`, `rdfUrl`, `rdf_url`, `rdf`, `graphUrl`, `sourceUrl`,
  `source_url`, or a `source` / `rdf` / `graph` nested object; metadata may
  carry the URL too. The normalized result is
  `{ url, format, serverLoad, serverLimit, metadata, record }`.
- A direct configuration whose metadata is not under `metadata` keeps the
  remaining top-level fields as metadata. A saved Plaza envelope keeps its
  envelope fields (`schemaVersion`, `tabLabel`, `editor`, …) as metadata when
  the provider record has no explicit `metadata`.
- A relative local RDF `url` is resolved against `baseDir` (the configuration
  file's directory) before the local-path/serverLoad validation. Graph
  configuration files live in the Plaza workspace by default; raw RDF sources
  may live beside it in the assets directory and are linked relative to the
  config file. KGV does not own a workspace path.

### `client.rdf.js` — RDF data access and processing

- `prettify(iri)` / `truncate` / `detectFormat` — label + format helpers.
- `buildKnowledgeGraph(quads)` — raw triples → `KnowledgeGraph`. Literals become
  `props` on their subject node; object-property triples become edges carrying
  the raw predicate IRI (`edge.predicate`) plus a human label (`edge.label`).
- `createN3RdfParser({ load })` — the `RdfParser` seam. The N3 module loader is
  **injected** (browser passes `import(N3_URL)`, tests pass a local `n3`), so
  the chunk itself never performs a dynamic `import()`.
- `createRdfParsers`, `fetchRdf`, `parseRdfText`, `EXAMPLE_ONTOLOGY_TTL`.

### `client.ontology.js` — semantic abstraction

- `buildOntology(kg)` → `Ontology`. Classification rules:
  1. subjects typed `rdfs:Class`/`owl:Class` are classes;
  2. objects of `rdf:type` are classes **unless** they are meta vocabulary
     (`rdfs:Class`, `owl:Class`, `rdf:Property`, `owl:*Property`);
  3. subjects/objects of `rdfs:subClassOf`, and objects of `rdfs:domain`/`range`
     are classes;
  4. subjects typed as a property declaration, or of `rdfs:subPropertyOf`/
     `domain`/`range`, are properties;
  5. a typed non-class non-property subject is an instance; `classOf` holds its
     primary type and `instancesOf` all its concrete types.
- Queries: `labelOf`, `ancestors`, `descendants`, `allInstancesOf`,
  `classHierarchy`.

### `client.semantic.js` — summarization + LOD + filtering

- `selectView(kg, ontology, state)` → `RenderView` at `state.level`:
  - `overview` — class nodes + `subClassOf` edges + class↔class aggregate edges
    (grouped by source-class, predicate, target-class with a `count`); falls
    back to the raw graph when no classes exist.
  - `class` — the focus class + direct super/sub classes + all (transitive)
    instances + type edges + intra-instance edges + boundary aggregate edges to
    neighbouring classes.
  - `entity` — the focus entity expanded breadth-first out to `state.maxHops`
    hops (configurable 1–6 in the editor), with a ghost frontier at
    `maxHops + 1` for further expansion; `rdf:type` edges are schema edges,
    never traversed.
- `advanceFocus` / `goUp` — click-to-drill navigation (class → entity, ghost →
  expand, back up one level).
- `applyFilter` — class / relation / label filtering.
- `finalizeView` — merges parallel `direct` edges between the same node pair
  into one edge (label `pred ×N`), then applies a degree-ranked render cap
  (`maxNodes`, default 400) that always keeps the focus node and reports
  `meta.truncated`.

### `client.slicing.js` — multi-resolution slicing engine

- `slice(kg, ontology, request)` dispatches on `request.strategy` through
  `SLICE_STRATEGY_REGISTRY`; every strategy returns the same `RenderView`
  shape (`nodes` with `kind`, `edges` with `kind`, `meta`).
- Strategies: `semanticSlice` (class/predicate/namespace/named-graph filter +
  grouping), `structuralSlice` (entity neighbourhood with depth, node budget,
  per-predicate limits), `summarizeSlice` (type/structural signature clusters),
  `sparqlSlice` (SELECT subset), `shaclSlice` (shape targets + paths),
  `owlSlice` (axioms/restrictions as units).
- Aggregated `cluster` nodes carry `members` + `hiddenCount`; `expandSlice`
  replaces one with its members in place, and the entry re-renders with position
  seeding (`seed`/`fixed`) so the rest of the layout is preserved.
- Schema predicates (`rdf:type`, `subClassOf`/`domain`/`range`, OWL axioms) are
  excluded from ABox traversal via `SCHEMA_PREDICATES`.
- The engine consumes the raw `kg.quads` (`{ s, p, o, g, literal }`) for
  SPARQL/SHACL slicing and named-graph grouping.

### `client.engine.js` — rendering

- `buildGraphology(view, deps, palette)` / `layoutGraph(graph, deps)` — pure
  graphology build + circular-seed/forceAtlas2 layout, exported for headless
  tests.
- `createSigmaEngine(container, handlers, { loadDeps })` — the
  `KnowledgeGraphEngine` seam: builds a `MultiDirectedGraph` (RDF is a
  multigraph), renders with sigma, binds hover/click neighbourhood
  highlighting, observes resize, exposes `fit()`/`destroy()`.
- **sigma@3.0.0 constraint** — only the `circle` node program and the
  `arrow`/`line` edge programs are bundled, so this adapter never relies on
  other node/edge types. Classes are distinguished by size + the `(n)` count
  label; aggregate/hierarchy/type edges all use `line`; direct edges use
  `arrow`.
- **Light-on-dark styling** — edge colors and node/edge label text are
  hard-coded light (`#b9c4d6` direct, `#7cc4ff` aggregate, `#a5b4cc` hierarchy,
  `#8b9bb4` type, near-white labels) because the user's background is deep dark
  gray. Aggregate/hierarchy/type edges render **no label** (parallel predicates
  otherwise stack into an unreadable clump); only `direct` edges carry a label.
- **Configurable colors** — node fills default to fixed, theme-independent hex
  values (`class` green, `resource` purple, `blank` orange, `ghost` gray) so
  they never degrade to white on macOS dark themes, and link (edge) colors
  (`direct`, `aggregate`, `hierarchy`, `type`) default to fixed light values.
  The editor's **Node colors / Link colors** palette overrides them per kind,
  persisted in the Plaza record as `record.nodeColors` / `record.edgeColors`;
  the engine applies them via `setColors` / `setEdgeColors`, and **Reset**
  clears the overrides back to defaults.
- **Label de-cluttering** — sigma's label grid is set to `labelGridCellSize:
  150`, so overlapping labels at the current zoom are reduced to at most one
  per 150px screen cell; the focused node's label is always kept visible via
  the `forceLabel` node attribute.
- **Multi-selection** — `setSelection(ids)` switches the engine into a
  selection render: selected nodes are emphasized and the direct edges between
  selected pairs are labeled (`pred` or `×N`), everything else is dimmed. With
  no selection, edge labels are hidden (only node labels render).
- **Sharp rendering** — `antiAliasingFeather: 0` removes the WebGL feather so
  node/edge borders are crisp.
- Theme colors for node *fills* are resolved to concrete values (`readToken`)
  because sigma's renderers cannot read CSS custom properties.

### `client.js` — orchestration + presentation

- Lazy chunk loaders (`loadDomain`, `loadEngineApi`) and the browser CDN loaders
  (`import(SIGMA_URL)`, …) — the only place dynamic `import()` lives.
- A **per-tab store** (`getStore(providerId)`) holding `{ status, kg, ontology,
  viewState }`, plus a shared domain cache that dedupes fetch/parse across tabs.
- React `KnowledgeGraphCanvas` (breadcrumb, legend, inspector) and
  `KnowledgeGraphEditor` (RDF data field + filesystem file explorer,
  format/reload, example, imported metadata, summary, filters, corpora).
- The editor's **RDF data** field accepts an `http(s)` URL or local path.
  **Browse files** opens the filesystem explorer: `RdfFileExplorer` runs
  `ls`/`find` through the Session terminal (`remote.terminal`) — the same
  mechanism as Plaza's Open picker — so it can navigate any readable directory,
  jump to a typed path, search recursively under the current folder, and pick a
  file as an absolute path. That path loads through the Host streaming parser.
  Manually typed local paths stream through the Host automatically; the old
  workspace-scoped `workspaceFiles.list` limit is gone.
- The canvas registers Plaza's `registerOpenFile` handler. A JSON file is read
  through `remote.workspaceFiles.readBytes`, normalized with
  `parseConfigDocument(document, { baseDir: parentPath(path) })`, and its
  metadata/source settings are persisted before
  loading the RDF URL. A raw RDF file (recognized by extension) is stat-resolved
  and streamed from the Host. The data view is registered with `openable: true`.
- The canvas registers the current view's entities/classes with
  `plaza.shared.register('kgv:<tabId>', ...)` and opens Plaza's shared search
  via `plaza.search.open` on **Ctrl+Enter**. Selected Cards are merged into the
  rendered view as overlay nodes (`cardOverlayRef`) without mutating the loaded
  RDF graph; the inspector shows the Card metadata and relationships. This is
  the first step toward the future semantic Card view (Plaza
  `docs/CARD_MODEL.md`).
- `apply(ctx)` registers the view into `plazaClient`.

### `src/rdf-loader.js` + `src/source-cache.js` — Host streaming load

- `streamRdf({ path | url, format, limit, cacheDir })` streams a local file or
  http(s) response through `n3.StreamParser` / `rdfxml-streaming-parser`
  (injected), never holding the whole document as a string, and builds the same
  `KnowledgeGraph` model the browser chunks consume. `limit` bounds ingestion
  (soft prefix, default 200 000); the result is cached as JSON under
  `~/.dsh/kgv-index-cache`.
- `index.js` exposes it at `POST /api/kgv-source/parse`; the client's
  "Load on the server" path calls it for local paths and URLs, skipping
  `client.rdf` parsing (it feeds the returned `kg` straight into `buildOntology`).

## Data flow (persistence)

```
first open (record = null)              user clicks Open / Load / example
  canvas resolveSource(record)            config.read → canvas.openFile
        └─ store.load(source)                   └─ fetch/parse (cached)
              └─ buildOntology → store          └─ onChange({ url/inline, stats, … })
              └─ selectView → engine.render          │
  canvas persists summary on first auto-load         ▼
                                              Plaza persists record
                                                     │
                                              canvas re-renders on record change

editor RDF data field / filesystem explorer
  └─ path or URL → store.load(source)
        ├─ http(s): browser fetch (or Host streaming when serverLoad is on)
        └─ local path: Host streaming parser
```

## Extension points

- **New graph engine:** implement the portable `render(view, options)` /
  `fit()` / `destroy()` seam in `client.engine.js` (or a new chunk), including
  the optional selection/color/thumbnail/capture/position methods the canvas
  uses, register it in `KG_ENGINE_REGISTRY`, and select it in the canvas's
  `loadEngineApi` call.
- **New RDF parser:** implement `parse(text, {format, baseIRI})`, register it in
  `createRdfParsers`, and route the store's `load`.
- **New LOD / view:** add a `state.level` branch in `selectView`.
- **New slicing strategy:** implement `strategy(kg, ontology, params, options)`
  in `client.slicing.js`, register it in `SLICE_STRATEGY_REGISTRY`, and add its
  label in `client.js` (`SLICE_LABELS`) + editor params in `sliceParamsFields`.
- **New demo data:** change `DEFAULT_RDF_URL` / `EXAMPLE_ONTOLOGY_TTL` in
  `client.rdf.js`.

## Constraints

- **Static bundle client half** — chunks are hand-written scripts that register
  via `window.__ModuleLoader__.load({ id, chunk, factory })`; only the shared
  `react` and `react-dom` modules are baseline (`react-dom` for portals).
  Libraries load via dynamic `import()` of pinned CDN URLs (in `client.js`
  only).
- **Chunk serving** — a chunk file must sit next to `client.js` and be named
  `client.<name>.js`; the module system serves it on demand from disk.
- **sigma.js needs concrete colors** — `readToken()` resolves `--dsw-alias-*`
  tokens at render time.
- **Cross-origin fetches need CORS** — jsDelivr and `raw.githubusercontent.com`
  are used (both send `access-control-allow-origin: *`).
