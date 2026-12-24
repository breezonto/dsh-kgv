# REQ-0 — Baseline requirements (dsh-kgv)

> This is the baseline requirements document. New requirements are added as
> `REQ-1.md`, `REQ-2.md`, … in this folder, one file per requirement/feature,
> edited by hand as the plugin evolves. `REQ-N.md` files capture *proposals*.

## Functional requirements (current state)

| # | Requirement | Status |
|---|---|---|
| 1 | Depend on (register into) `dsh-plaza` — Host `plaza.registerProvider` + Client `plazaClient.register`. | ✅ |
| 2 | Add a **Knowledge Graph** tab to the Plaza view. | ✅ |
| 3 | Visualize with sigma.js, not a from-scratch layout/render algorithm. | ✅ |
| 4 | Define a portable `KnowledgeGraphEngine` interface and a `KnowledgeGraph` model so the graph library can be swapped. | ✅ |
| 5 | Define a portable `RdfParser` interface (N3.js default) so the parser can be swapped. | ✅ |
| 6 | Load RDF (Turtle / N3 / N-Triples) from a web URL for demonstration (default: Tim Berners-Lee's FOAF card). | ✅ |
| 7 | Implement Plaza's abstract `transform → corpora` contract (`kgvTransform`). | ✅ |
| 8 | Persist the source and summary across chat sessions via Plaza. | ✅ |
| 9 | Docs in `docs/` plus this `requirements/` folder. | ✅ |
| 10 | Register current view entities/classes in Plaza's shared context and open Plaza's shared Card/entity search on Ctrl+Enter. | ✅ (REQ-10) |
| 11 | Read graph configuration files from the shared Plaza workspace and resolve relative local RDF source URLs against the config file's directory. | ✅ (REQ-11) |

## Non-functional requirements

- **Zero runtime build step:** plain JavaScript; sigma.js / graphology /
  forceatlas2 / N3.js are loaded via dynamic `import()` of CDN URLs, never
  `require` (except baseline `require('react')`).
- **Graceful degradation:** a failed fetch/parse/engine load shows a status
  message; a failed force-directed layout falls back to the circular layout.
- **Portability:** the React view references only the engine and parser
  interfaces, never sigma.js or N3.js directly.

## Constraints (imposed by DSH / sigma.js / N3.js)

1. **A static bundle client half** can only `require('react')` — libraries are
   loaded by `import()` of CDN URLs.
2. **Cross-origin fetches need CORS** — jsDelivr and `raw.githubusercontent.com`
   send `access-control-allow-origin: *`.
3. **sigma.js v3 needs graphology** and node `x`/`y`/`size`/`color` attributes;
   RDF is a multigraph, so the adapter uses `MultiDirectedGraph`.
4. **sigma.js colors must be concrete** — resolve `--dsw-alias-*` tokens with
   `readToken()` at render time (WebGL/canvas cannot use CSS custom properties).
5. **N3.js format keys are matched by their last word** — pass `'text/n3'` or
   `'application/n-triples'`.
6. **sigma@3.0.0 bundles only the `circle` node program and the `arrow`/`line`
   edge programs** — the adapter must not set other node/edge types.

## Roadmap

- ~~Ontology-driven summarization, semantic LOD, focus + context, filtering.~~
  **Done** — see `REQ-2.md`.
- A second engine adapter (e.g. Cytoscape.js) to exercise the portability seam.
- RDF/XML and JSON-LD parsers.
- Inline RDF paste (arbitrary user-supplied RDF text, beyond the example
  ontology button) and node/edge management actions (hide, re-center).
- A bundled/offline sigma.js to remove the CDN dependency.

## Convention for `REQ-N.md`

Each future requirement file should state, at minimum:

- **Summary** — one line.
- **Motivation** — why.
- **Acceptance criteria** — checkable outcomes.
- **Design notes / constraints** — anything DSH/sigma-specific.
- **Status** — proposed / in-progress / done / blocked.
