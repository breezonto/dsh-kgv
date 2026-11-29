# dsh-kgv — Architecture

## Overview

dsh-kgv is a **dependent bundle** of `dsh-plaza`, structured the same way as
`dsh-babylon`. It has no panels of its own; it contributes to Plaza on both
sides.

```
browser (client.js)                              Host process
┌────────────────────────────────────┐            ┌──────────────────────────────────┐
│ plazaClient.register({             │            │ plaza.registerProvider({          │
│   id: 'kgv',                       │            │   id: 'kgv',                      │
│   label: 'Knowledge Graph',        │            │   label: 'Knowledge Graph',       │
│   canvas: KnowledgeGraphCanvas,    │            │   transform: kgvTransform,        │
│   editor: KnowledgeGraphEditor,    │            │ })                                │
│ })                                 │            └──────────────────────────────────┘
│                                    │
│ KnowledgeGraphCanvas               │
│  └─ KG_ENGINE_REGISTRY.sigma       │
│      └─ createSigmaEngine          │
│          ├─ build MultiDirectedGraph
│          ├─ circular seed + FA2    │
│          └─ Sigma (WebGL)          │
│ KnowledgeGraphEditor               │
│  ├─ RDF source URL + format        │
│  ├─ Load → RDF_PARSER_REGISTRY.n3  │
│  └─ Extract corpora → transform    │── POST /api/plaza/kgv/transform ──▶
└────────────────────────────────────┘            └──────────────────────────────────┘
```

## Portability seams

The requirement to avoid locking in sigma.js (and to make future migration to
another knowledge-graph implementation cheap) is met with two small interfaces
plus one data model, all defined in `client.js`.

### 1. `KnowledgeGraph` (data model)

A plain, engine- and parser-agnostic object:

```js
{
  nodes: [{ id, label, kind: 'resource' | 'blank', value, props: [{ label, value }] }],
  edges: [{ id, source, target, label }],
  stats: { nodeCount, edgeCount, literalCount },
  entities: string[],
  relations: string[],
}
```

The model carries **no layout coordinates**. Layout is an engine concern, so
persisted data stays portable when the engine changes.

### 2. `KnowledgeGraphEngine` (visualization seam)

An object shape, not a class hierarchy:

```js
{
  render(graph) → Promise<void>,  // build, lay out, and draw
  fit() → void,
  destroy() → void,
}
```

Implementations live in `KG_ENGINE_REGISTRY`:

```js
const KG_ENGINE_REGISTRY = { sigma: createSigmaEngine }
```

`KnowledgeGraphCanvas` calls `KG_ENGINE_REGISTRY.sigma(container, handlers)`
and talks only to the returned shape. A Cytoscape.js, vis.js, or d3-force
adapter would implement the same shape and be registered beside it; the canvas
component would not change.

### 3. `RdfParser` (parsing seam)

```js
{ parse(text, { format, baseIRI }) → Promise<KnowledgeGraph> }
```

Implementations live in `RDF_PARSER_REGISTRY` (`n3` today). `fetchRdf` routes
the fetch → parse → build pipeline through this seam, so a JSON-LD parser, an
RDF/XML parser, or a server-side parser can replace N3.js without touching the
editor.

## Components

### Host half — `index.js`

1. **`kgvTransform(record)`** — the abstract `transform → corpora` contract:
   renders the persisted summary (URL, entities, relations, counts) as
   LLM-readable text.
2. **`apply(ctx)`** — `inject: ['plaza']`; calls
   `ctx.plaza.registerProvider({ id: 'kgv', label, description, transform })`
   and keeps the disposer in a `ctx.effect`.

### Browser half — `client.js`

3. **`fetchRdf(url)`** — `fetch()` the source, parse through
   `RDF_PARSER_REGISTRY.n3`, and return a `KnowledgeGraph`.
4. **`KnowledgeGraphCanvas({ record, ... })`** — creates the engine once, then
   re-fetches/re-renders when the persisted `record.url` changes. Renders
   status, a node/edge count badge, a legend, and a selected-node detail card.
5. **`KnowledgeGraphEditor({ record, ... })`** — RDF source URL input, format
   select, Load button, graph summary, and Extract-corpora output.
6. **`createSigmaEngine(container, handlers)`** — the sigma.js adapter:
   - builds a `MultiDirectedGraph` (RDF is a multigraph: parallel predicates
     between the same nodes are legal);
   - seeds a circular layout, then refines with
     `graphology-layout-forceatlas2` (falls back to circular on failure);
   - constructs `Sigma`, binds hover/click highlighting via `nodeReducer` /
     `edgeReducer`, observes container resize, and exposes `fit()`/`destroy()`.

## Data flow

```
first open (record = null)          user clicks Load
  record.url = DEFAULT_RDF_URL        editor fetchRdf(url)
        │                                └─ parse → KnowledgeGraph
        ▼                                └─ onChange({ url, format, stats, ... })
  canvas fetchRdf(url)                         │
        │                                      ▼
        └─ parse → KnowledgeGraph        Plaza persists record
        └─ engine.render(graph)                │
                └─ MultiDirectedGraph          ▼
                └─ circular + FA2        canvas sees record.url change
                └─ Sigma + fit                └─ fetch + render again
```

## DSH APIs used

| API | Use |
|---|---|
| `ctx.plaza.registerProvider` (Host) | Registers the `kgv` provider + `transform`. |
| `ctx.plazaClient.register` (Client) | Registers the canvas + editor data view. |
| `plaza.transform(id, record)` (Client) | Extract corpora via the Host `transform`. |
| `plaza.get` / `plaza.put` (Client) | Persist the record (via Plaza's `onChange`). |

## Service `inject`

- Host `index.js`: `['plaza']`.
- Client `client.js`: `['plazaClient']`.

## Extension points

- **New graph engine:** implement the engine shape, register it in
  `KG_ENGINE_REGISTRY`, and update the one `KG_ENGINE_REGISTRY.sigma(...)` call.
- **New RDF parser:** implement the parser shape, register it in
  `RDF_PARSER_REGISTRY`, and route `fetchRdf`.
- **New layout:** edit `layout()` / `seedCircular()` in the sigma adapter.
- **New demo data:** change `DEFAULT_RDF_URL`.
- **New editor field:** add a field to `KnowledgeGraphEditor` and include it in
  the `onChange` patch (Plaza persists the whole record automatically).

## Constraints and their implications

- **Static bundle client half** → only `require('react')`; sigma/graphology/
  forceatlas2/N3 are loaded via dynamic `import()` of pinned CDN URLs.
- **Cross-origin fetches need CORS** → jsDelivr and `raw.githubusercontent.com`
  are used (both send `access-control-allow-origin: *`).
- **sigma.js needs concrete colors** → `readToken()` resolves `--dsw-alias-*`
  tokens to concrete values at render time (WebGL/canvas cannot use CSS vars).
- **WebGL renderer** → a failed engine/CDN load is caught and shown as a status
  message in the canvas.
