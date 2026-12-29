# dsh-kgv

![The example of NCIT](./assets/ncit-figure.png)

Ontology-driven knowledge-graph visualization and management for
[dsh-plaza](../dsh-plaza/README.md).

Adds a **Knowledge Graph** data view to Plaza. It loads RDF (Turtle, N3, or
N-Triples, plus RDF/XML for `.owl`/`.rdf`), extracts an ontology (classes,
hierarchy, properties), and renders the graph at three **semantic levels of
detail** with [sigma.js](https://www.sigmajs.org). For large datasets it adds a
**multi-resolution slicing engine** — semantic, structural, signature-summary,
SPARQL, SHACL, and OWL-aware strategies that produce manageable subgraphs with
progressive, layout-preserving expansion. Parsing, semantic abstraction,
slicing, and rendering sit behind small portable seams, so the RDF parser, a
slice strategy, or the graph library can be swapped without touching the React
view.

## Documentation

- [`AGENTS.md`](AGENTS.md) — shared context and hard-won DSH constraints.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — layers, seams, and data flow.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — debug loop, tests, manual checklist.
- [`docs/WIKI.md`](docs/WIKI.md) — FAQ, troubleshooting, glossary.
- [`docs/requirements/REQ-0.md`](docs/requirements/REQ-0.md) — current requirements; feature records are `REQ-N.md`, retired entries are in [`ARCHIVE.md`](docs/requirements/ARCHIVE.md).
- [Plaza terminology](../dsh-plaza/docs/TERMINOLOGY.md) — shared vocabulary for Plaza and its dependent plugins.
- [`../SKILL.md`](../SKILL.md) — orchestration and installation guide for the Plaza plugin family.

## What it adds

- A **Knowledge Graph** data view, opened from **+** in the Plaza header.
- **Shared context** — the current view's entities/classes are registered with
  `plaza.shared`, so they are searchable from other Plaza views (for example
  the Ontology Documents search).
- **Shared search** — **Ctrl+Enter** opens Plaza's shared search palette.
  Selecting a Card adds an overlay node whose details show the Card
  metadata and relationships; entity/class results select or overlay a node.
- **Ontology extraction** — detects classes (`rdf:type`, `rdfs:Class`,
  `owl:Class`, `rdfs:subClassOf`, `rdfs:domain`/`range`), the class hierarchy,
  and object/data properties, then classifies instances.
- **Semantic levels of detail (LOD)**:
  - **Overview** — classes + `subClassOf` hierarchy + class↔class relationships
    aggregated from instance edges (counted);
  - **Class** — one class, its instances, intra-instance edges, and boundary
    relationships to neighbouring classes (focus + context);
  - **Entity** — one entity expanded breadth-first across a configurable number
    of hops (default 2, set **Display → Max hops** in the editor), with a ghost
    frontier for progressive expansion.
- **Focus + context and filtering** — click to drill down, a breadcrumb to go
  back up, and class / relation / label filters.
- **Coordinated views** — the graph canvas and an entity inspector, both driven
  by one per-tab store.
- **Performance-aware rendering** — lazy chunk loading, a parse/ontology cache,
  and a render cap that truncates oversized views by degree.
- **Multi-resolution slicing** — composable pure strategies: semantic (class /
  predicate / namespace / named-graph filter + grouping), structural
  (entity-centred neighbourhood with depth, node budget, and per-predicate
  limits), hierarchical summarization (semantic/structural signatures), SPARQL
  (SELECT subset), SHACL (shape targets + paths), and OWL (logical axioms and
  restrictions as semantic units).
- **Progressive expansion** — aggregated group/cluster nodes expand in place,
  preserving the rest of the layout.
- **Streaming load (no size cap)** — a server-side loader streams local
  filesystem paths and http(s) URLs through `n3` / `rdfxml-streaming-parser` in
  chunks, bounds the in-memory graph with a configurable quad limit, and caches
  the index to `~/.dsh/kgv-index-cache` — so an 800 MB ontology like NCIt loads
  partially and instantly on repeat. The quad limit is a *prefix* bound: it loads
  the first `N` triples in file order; offset-paging and a full disk-backed index
  are documented as future work in
  [`docs/requirements/REQ-7.md`](docs/requirements/REQ-7.md).
- **RDF data field + filesystem file explorer** — the editor accepts an
  `http(s)` URL or local filesystem path in its **RDF data** field and offers
  **Browse files**, a modal explorer of the Host filesystem with an editable
  path, home/up navigation, recursive search under the current folder, and an
  optional hidden-entry toggle. Picking a file loads its absolute path through
  the Host streaming parser; a manually typed local path streams too. The
  explorer is not confined to the workspace.
- **Configuration import via Plaza's Open button** — a JSON configuration
  supplies graph metadata and the RDF URL (plus optional format / server-load
  settings); the graph loads immediately. A configuration saved by Plaza's
  **Save configuration** can be re-imported too, and **Open** also accepts raw
  RDF files by extension. Plaza's Open dialog starts in the current Plaza
  workspace, where graph configuration files live. The Save configuration row
  is hidden for the Knowledge Graph view.
- An **editor panel** for the RDF data source and filesystem file explorer,
  format and reload controls, an example ontology, the imported metadata, the
  graph/ontology summary, filters, and LLM-readable corpora extraction.
- Persistence of the source and summary across sessions via Plaza.

## Configuration JSON

Open a JSON configuration through Plaza's header **Open** button. A minimal
configuration is:

```json
{
  "metadata": {
    "title": "Example knowledge graph",
    "description": "Imported metadata"
  },
  "url": "https://example.org/graph.ttl"
}
```

Optional source fields are `format` (`auto`, `text/n3`,
`application/n-triples`, `application/rdf+xml`), `serverLoad` (stream through
the Host loader), and `serverLimit` (quad prefix bound). `rdfUrl`, `rdf_url`,
`rdf`, `sourceUrl`, or `source_url` are accepted as URL aliases, and the URL may
live inside `metadata`, `source`, `rdf`, or `graph`. A Plaza-saved configuration
(`{ schemaVersion, data: { url, metadata, ... } }`) is unwrapped and its
provider record is restored.

Graph configuration files live in the **Plaza workspace** configured in Plaza
settings; Plaza's Open dialog starts there. For a local RDF source, `url` can be
an absolute path or a path relative to the configuration file (for example
`../kgs/graph.ttl`), with `serverLoad: true`. Raw RDF source data can stay
outside the workspace in the surrounding assets directory:

```json
{
  "url": "../kgs/graph.ttl",
  "serverLoad": true
}
```

Raw RDF files can be loaded either through Plaza's **Open** button (by
extension: `.ttl`, `.turtle`, `.n3`, `.nt`, `.trig`, `.rdf`, `.rdfxml`,
`.owl`, `.xml`) or through the editor's **RDF data** field / filesystem file
explorer. Those loads are streamed from the Host; JSON-configuration metadata
and saved view state apply only to configuration imports.

## Portability design

The browser half is split into package-local chunks (loaded on demand through
`require.async`), each a pure, testable module with a documented boundary:

| Chunk | Responsibility |
|---|---|
| `src/client.config.js` | Imported JSON configuration normalization (metadata + RDF URL; direct or Plaza envelope). |
| `src/client.rdf.js` | RDF parsing + raw `KnowledgeGraph` build, named graphs + compact quads (layer 1). |
| `src/client.ontology.js` | Ontology extraction, classification, hierarchy (layer 2). |
| `src/client.semantic.js` | Summarization + semantic LOD view selection + filtering (layer 3). |
| `src/client.slicing.js` | Multi-resolution slicing engine (semantic/structural/summarize/SPARQL/SHACL/OWL + expansion). |
| `src/client.engine.js` | sigma.js renderer behind the `KnowledgeGraphEngine` seam (layer 4). |
| `src/client.js` | Entry: per-tab store, React views, and registration. |

The two seams from v1 are preserved:

- **`KnowledgeGraphEngine`** — the portable rendering seam. Its required shape
  is `render(view, options)` / `fit()` / `destroy()`; the current sigma engine
  also provides `setSelection`, color overrides, thumbnails, `capture`, and
  `getNodePositions` for the canvas features. Only `createSigmaEngine` exists
  today, registered in `KG_ENGINE_REGISTRY`; another engine implements the
  same shape and registers beside it.
- **`RdfParser`** — `parse(text, { format, baseIRI }) → KnowledgeGraph`. Only
  `createN3RdfParser` (N3.js) exists today; the N3 module loader is injected so
  a JSON-LD / RDF/XML / server-side parser can replace it.

The `KnowledgeGraph` data model carries no layout coordinates, and aggregated
nodes/edges are visual abstractions — the underlying graph is never mutated.

## Default demo data

On first open (no persisted record) the view loads Tim Berners-Lee's FOAF card
(CORS-enabled); the editor's **Load example ontology** button loads a small
university TBox+ABox that exercises `subClassOf`, `domain`/`range`, and
multi-class instances.

## Future direction

KGV is intended to become the **semantic view** of Plaza Cards and external
linked data (for example Wikidata). The current Card overlay is the first
step: a searched Card becomes a node whose inspector shows its metadata and
relationships. Future work can persist these overlays, expand Card
relationships by ontology class, and reconcile `metadata.externalIds` /
`sameAs` links through a Plaza-provided reconciler. See Plaza's
[`docs/CARD_MODEL.md`](../dsh-plaza/docs/CARD_MODEL.md) for the full design;
external reconciliation is deliberately not implemented yet.

## Requirements

- DeepSeek Harness `^0.3.0-rc.1`.
- The `dsh-plaza` plugin installed and enabled.
- A running DSH profile with the Web GUI.
- Browser internet access (sigma.js, graphology, forceatlas2, N3.js, and the
  RDF source are fetched from CDNs/URLs).
- Host runtime dependencies `n3` + `rdfxml-streaming-parser` (pure JS, installed
  automatically when the bundle is installed) for server-side streaming load.

## Install

1. Install **dsh-plaza** first.
2. In DSH: **Settings → Plugins → Add plugin**, choose this directory, or use
   the plugin manager `install_bundle` with this directory as `target`.

## Test

Unit + functional tests run in Node (no browser, no DSH):

```sh
cd test && npm install && node --test
```

The large-source tests read the raw `kgs/ncit.owl` beside the shared example
Plaza workspace (`PLAZA_WORKSPACE`, defaulting to the example workspace, and
`PLAZA_ASSETS` defaulting to its parent directory).
