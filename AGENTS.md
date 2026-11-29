# AGENTS.md

> Shared context for AI agents and any base model working on this repository.

## What this is

**dsh-kgv** (`@local/dsh-kgv`) is a **dependent plugin of `dsh-plaza`**, exactly
like `dsh-babylon`. It registers a **Knowledge Graph** data view into Plaza:
the canvas renders an RDF graph with [sigma.js](https://www.sigmajs.org), and
the editor loads RDF (Turtle / N3 / N-Triples) from a URL, shows a summary, and
extracts the graph as LLM-readable corpora.

## Critical DSH constraints (do not re-learn these the hard way)

1. **A dependent plugin registers twice.** Host: `inject: ['plaza']` +
   `ctx.plaza.registerProvider({ id, label, description, transform })`.
   Client: `inject: ['plazaClient']` +
   `ctx.plazaClient.register({ id, label, canvas, editor })`. Both ids are
   `'kgv'`.
2. **Static bundle client half** — only `require('react')`; everything else is
   `React.createElement` + theme tokens (`var(--dsw-alias-*)`). sigma.js,
   graphology, forceatlas2, and N3.js are loaded via dynamic `import()` of
   pinned CDN URLs, never `require`.
3. **Cross-origin fetches need CORS.** jsDelivr and `raw.githubusercontent.com`
   both send `access-control-allow-origin: *`.
4. **sigma.js v3 needs `graphology`** and node `x`/`y`/`size`/`color`
   attributes. The adapter builds a `MultiDirectedGraph` (RDF is a multigraph),
   seeds a circular layout, then refines with
   `graphology-layout-forceatlas2` (falls back to circular on failure).
5. **sigma.js colors are concrete** — its WebGL/canvas renderers cannot use CSS
   custom properties, so `readToken()` resolves theme tokens to concrete values
   at render time.
6. **Cleanup is mandatory** — `engine.destroy()` (which calls `sigma.kill()`) in
   the canvas effect cleanup, and the `plaza.register` disposer in
   `ctx.effect`.
7. **N3.js format keys are matched by their last word** — pass `'text/n3'`
   (Turtle + N3) or `'application/n-triples'`; `detectFormat` auto-selects.

## Where things live

| File | Purpose |
|---|---|
| `index.js` | Host half: registers the `kgv` provider + `kgvTransform` (corpora). |
| `client.js` | Browser half: `KnowledgeGraphCanvas` + `KnowledgeGraphEditor`, plus the `KnowledgeGraphEngine`/`RdfParser` seams. |
| `cordis.patch.yml` | Loader patch that inserts the `kgv` row. |
| `package.json` | Manifest (`dsh.bundle.patch` + `dsh.client` with `@local/dsh-plaza` in inject). |
| `locale/*.json` | Display metadata (`meta.title` / `meta.description`). |
| `icon.svg` | Panel icon (a node-edge graph). |
| `docs/ARCHITECTURE.md` | Components, data flow, portability seams. |
| `docs/DEVELOPMENT.md` | Setup, debug loop, adding another engine/parser. |
| `docs/requirements/REQ-0.md` | Baseline requirements; `REQ-N.md` files are the change log. |

## Extension cheatsheet

- **Change the demo data:** edit `DEFAULT_RDF_URL` in `client.js`.
- **Add a graph engine:** implement the `KnowledgeGraphEngine` shape
  (`render`/`fit`/`destroy`), register it in `KG_ENGINE_REGISTRY`, and select
  it in `KnowledgeGraphCanvas` (it currently calls
  `KG_ENGINE_REGISTRY.sigma(...)`).
- **Add an RDF parser:** implement `parse(text, options) → KnowledgeGraph`,
  register it in `RDF_PARSER_REGISTRY`, and route `fetchRdf` to it.
- **Change the layout:** edit `layout()` / `seedCircular()` in the sigma
  adapter.
- **After any `client.js`/`package.json` change:** `plugin_manager` `set_plugin`
  with `target: 'include:kgv'`, `enabled: true` to recompose; then refresh and
  open **Plaza** → **Knowledge Graph**. Watch the browser console for
  `dsh-kgv:` log/error lines.
