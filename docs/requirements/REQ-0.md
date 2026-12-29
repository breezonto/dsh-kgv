# REQ-0 — Current requirements (dsh-kgv)

> This is the sole requirements record for `dsh-kgv`. It describes current
> behavior, not a changelog; earlier feature records remain in git history.
> Update this file in place when behavior changes.

## Functional requirements (current state)

| Area | Current behaviour |
|---|---|
| Base integration | Host `plaza.registerProvider` and Client `plazaClient.register` with id `kgv`; `kgvTransform` implements Plaza's `transform(data) -> corpora` contract. Source, metadata, and summary persist through Plaza records. |
| Knowledge Graph view | Adds a **Knowledge Graph** data view to Plaza's **+** menu, with a graph canvas and a right-side editor panel. |
| Engine seam | sigma.js renders through the portable `KnowledgeGraphEngine` interface (`render`/`fit`/`destroy`), using graphology with circular-seed/forceatlas2 layout and concrete theme-token colors. |
| RDF loading | Parses Turtle, N3, N-Triples, and RDF/XML; loads `http(s)` URLs and local paths. The Host streaming loader bounds in-memory quads with a configurable prefix limit and caches the bounded result under `~/.dsh/kgv-index-cache`; smaller sources can use the browser parser/CDN path. The default demo source is Tim Berners-Lee's FOAF card; **Load example ontology** provides an in-memory example. |
| Ontology and LOD | Extracts classes, hierarchy, and properties; renders overview, class, and entity levels with focus + context, breadcrumbs, class/relation/label filters, and a coordinated entity inspector. |
| Slicing | Multi-resolution slicing engine with semantic, structural, summary, SPARQL-subset, SHACL, and OWL-aware strategies; cluster nodes expand in place while preserving layout. |
| Thumbnails | Agent tool (`kgv_set_node_thumbnail`) and manual upload download/cache images into `~/.dsh/thumbnails` by default and persist the used directory; the editor exposes **Thumbnails directory**. |
| Shared context | Registers visible entities/classes with `plaza.shared`; Ctrl+Enter opens Plaza's shared search palette. Selected Cards become overlay nodes with metadata/relationships; entities/classes select or overlay nodes. |
| Configuration and RDF sources | Plaza's **Open** imports JSON configurations or raw RDF files. The editor's **RDF data** field and filesystem explorer load raw RDF directly. Configuration files live in the Plaza workspace and may reference local RDF by relative path. |
| Documentation | README, architecture, development guide, wiki, and this requirements file. |

## Non-functional requirements

- **Zero runtime build step:** plain JavaScript. sigma.js, graphology,
  forceatlas2, N3.js, and RDF/XML load through dynamic `import()` of CDN or
  Host modules; the browser half requires only baseline React/ReactDOM.
- **Graceful degradation:** failed fetch/parse/engine load shows a status
  message; a failed force-directed layout falls back to the circular layout;
  the canvas/editor has a local render-error boundary.
- **Portability:** the React view references the engine, parser, and slicing
  seams rather than sigma.js or N3.js internals.

## Constraints (imposed by DSH / sigma.js / N3.js)

1. A static bundle's Client half can require only baseline modules; libraries
   load by dynamic `import()` of pinned URLs.
2. Cross-origin fetches need CORS; the pinned CDN and source hosts provide it.
3. sigma.js v3 needs graphology node `x`/`y`/`size`/`color` attributes; RDF is a
   multigraph, so the adapter uses `MultiDirectedGraph`.
4. sigma.js colors must be concrete; `readToken()` resolves `--dsw-alias-*`
   tokens at render time.
5. N3.js format keys are matched by their last word (`text/n3`,
   `application/n-triples`).
6. sigma@3.0.0 ships only the `circle` node program and the `arrow`/`line` edge
   programs, so the adapter must not set other node/edge types.
7. The streaming RDF loader materializes only a prefix of the file: triples
   after the configured quad limit are never ingested. Raising the limit only
   lengthens that prefix.

## Open items / roadmap

- Offset paging (`offset` + `limit`) and a full disk-backed index so every
  region of a large ontology is reachable.
- A second engine adapter (for example Cytoscape.js) to exercise the
  portability seam.
- JSON-LD parser and inline RDF paste beyond the example ontology button.
- Node/edge management actions (hide, re-center).
- A bundled/offline sigma.js to remove the CDN dependency.
- Future semantic Card view and external reconciliation (Plaza's
  `docs/CARD_MODEL.md`).
