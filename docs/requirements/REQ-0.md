# REQ-0 — Current requirements (dsh-kgv)

> Current-state baseline. Detailed feature records live in `REQ-N.md`; retired
> or merged records are summarized in [`ARCHIVE.md`](ARCHIVE.md). New
> requirements use the same format: summary, behaviour/acceptance criteria,
> design notes, and status.

## Functional requirements (current state)

| Area | Current behaviour |
|---|---|
| Base integration | Host `plaza.registerProvider` and Client `plazaClient.register` with id `kgv`; `kgvTransform` implements the Plaza `transform(data) -> corpora` contract. Source, metadata, and summary persist through Plaza records. |
| Knowledge Graph view | Adds a **Knowledge Graph** data view to Plaza's **+** menu, with a graph canvas and a right-side editor panel. |
| Engine seam | sigma.js renders through the portable `KnowledgeGraphEngine` interface (`render`/`fit`/`destroy`), using graphology with circular-seed/forceatlas2 layout and concrete theme-token colors. |
| RDF loading | Parses Turtle, N3, N-Triples, and RDF/XML; loads `http(s)` URLs and local paths, with a Host streaming loader (quad-prefix limit and disk index cache) and a browser parser/CDN path for smaller sources. The default demo source is Tim Berners-Lee's FOAF card; **Load example ontology** provides an in-memory example. |
| Ontology and LOD | Extracts classes, hierarchy, and properties; renders overview, class, and entity levels with focus + context, breadcrumbs, class/relation/label filters, and a coordinated entity inspector. |
| Slicing | Multi-resolution slicing engine with semantic, structural, summary, SPARQL-subset, SHACL, and OWL-aware strategies; cluster nodes expand in place while preserving layout. |
| Thumbnails | Agent tool (`kgv_set_node_thumbnail`) and manual upload download/cache images into `~/.dsh/thumbnails` by default and persist the used directory; the editor exposes **Thumbnails directory**. |
| Shared context | Registers visible entities/classes with `plaza.shared`; Ctrl+Enter opens Plaza's shared search palette. Selected Cards become overlay nodes with metadata/relationships; entities/classes select or overlay nodes. |
| Configuration and RDF sources | Plaza's **Open** imports JSON configurations or raw RDF files. The editor's **RDF data** field and filesystem explorer load raw RDF directly. Configuration files live in the Plaza workspace and may reference local RDF by relative path (REQ-8, REQ-11). |
| Docs | Architecture, development guide, and this requirements folder. |

## Non-functional requirements

- **Zero runtime build step:** plain JavaScript; sigma.js / graphology /
  forceatlas2 / N3.js / RDF/XML load through dynamic `import()` of CDN or Host
  modules, never runtime bundling. The browser half requires only baseline
  `react`/`react-dom`.
- **Graceful degradation:** failed fetch/parse/engine load shows a status
  message; a failed force-directed layout falls back to the circular layout;
  KGV canvas/editor has a local render-error boundary.
- **Portability:** the React view references the engine, parser, and slicing
  seams rather than sigma.js or N3.js internals.

## Constraints (imposed by DSH / sigma.js / N3.js)

1. A static bundle's client half can require only baseline modules; libraries
   load by dynamic `import()` of pinned URLs.
2. Cross-origin fetches need CORS (jsDelivr and raw.githubusercontent.com
   provide it).
3. sigma.js v3 needs graphology node `x`/`y`/`size`/`color` attributes; RDF is a
   multigraph, so the adapter uses `MultiDirectedGraph`.
4. sigma.js colors must be concrete; `readToken()` resolves `--dsw-alias-*`
   tokens at render time.
5. N3.js format keys are matched by their last word (`text/n3`,
   `application/n-triples`).
6. sigma@3.0.0 ships only the `circle` node program and the `arrow`/`line` edge
   programs, so the adapter must not set other node/edge types.

## Open items / roadmap

- A second engine adapter (for example Cytoscape.js) to exercise the portability
  seam.
- JSON-LD parser.
- Offset paging and a full disk-backed index so a whole large ontology, not
  only a quad prefix, is explorable (REQ-7).
- Inline RDF paste beyond the example ontology button.
- Node/edge management actions (hide, re-center).
- A bundled/offline sigma.js to remove the CDN dependency.
- Future semantic Card view and external reconciliation (Plaza's
  `docs/CARD_MODEL.md`).

## Convention for `REQ-N.md`

Each requirement file states at minimum: summary, behaviour/acceptance criteria,
design notes and constraints, and status.
