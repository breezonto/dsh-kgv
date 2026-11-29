# dsh-kgv

Knowledge graph visualization and management for [dsh-plaza](../dsh-plaza/README.md).

Adds a **Knowledge Graph** tab to the Plaza view. It loads RDF data (Turtle,
N3, or N-Triples) from a URL and renders it as an interactive node-edge graph
with [sigma.js](https://www.sigmajs.org). Parsing and rendering are both behind
small portable interfaces so the graph library or RDF parser can be swapped
without touching the React view.

## What it adds

- A **Knowledge Graph** data view in Plaza's tab bar (between the other data
  views contributed by plugins such as `dsh-babylon`).
- A **canvas** that fetches and renders the RDF source as a directed graph:
  resource nodes, blank nodes, and labeled predicate edges. Hover or click a
  node to highlight its neighborhood; click empty space to clear.
- An **editor** (Plaza's right sidebar) to set the RDF source URL and format,
  load it, see a summary (entities / relations / literal values), and extract
  the graph as LLM-readable corpora text.
- Persistence of the source URL and summary across chat sessions via Plaza.

## Portability design

`client.js` defines two seams so the visualization and parsing are not locked
to specific libraries:

- `KnowledgeGraphEngine` — an object shape
  (`render(graph)` / `fit()` / `destroy()`) that renders a `KnowledgeGraph` into
  a DOM container. The only implementation today is `createSigmaEngine`
  (sigma.js), registered in `KG_ENGINE_REGISTRY`. A Cytoscape.js, vis.js, or
  d3-force adapter would implement the same shape and be registered alongside
  it, with no changes to the canvas component.
- `RdfParser` — `parse(text, { format, baseIRI }) → KnowledgeGraph`. The only
  implementation today is `createN3RdfParser` (N3.js), registered in
  `RDF_PARSER_REGISTRY`.

The `KnowledgeGraph` data model carries no layout coordinates, so a persisted
graph remains portable across engines. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Default demo data

On first open (no persisted record) the view loads Tim Berners-Lee's FOAF card
from `raw.githubusercontent.com` (verified CORS-enabled):

```
https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3
```

## Requirements

- DeepSeek Harness `^0.2.3-alpha.2`.
- The `dsh-plaza` plugin installed and enabled.
- A running DSH profile with the Web GUI.
- Browser internet access (sigma.js, graphology, forceatlas2, N3.js, and the
  RDF source are fetched from CDNs/URLs).

## Install

1. Install **dsh-plaza** first.
2. In DSH: **Settings → Plugins → Add plugin**, choose this directory, or use
   the plugin manager `install_bundle` with this directory as `target`.

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the debug loop.
