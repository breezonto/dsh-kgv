# AGENTS.md

> Shared context for AI agents and any base model working on this repository.
> Use the shared vocabulary in
> [`../dsh-plaza/docs/TERMINOLOGY.md`](../dsh-plaza/docs/TERMINOLOGY.md).

## What this is

**dsh-kgv** (`@local/dsh-kgv`) is a **dependent plugin of `dsh-plaza`**, exactly
like `dsh-babylon`. It registers a **Knowledge Graph** data view into Plaza.
The browser half is ontology-driven and split into **package-local chunks**
(`client.*.js`) loaded on demand; the canvas renders RDF with
[sigma.js](https://www.sigmajs.org), and the editor loads RDF (Turtle / N3 /
N-Triples), shows the ontology + summary, and extracts LLM-readable corpora.
Its RDF source can be entered in the editor's **RDF data** field (URL or local
path) with a filesystem-wide file explorer, or imported through the Plaza
header **Open** button as a JSON configuration carrying metadata and the RDF URL;
**Open** also accepts raw RDF files by extension.
KGV participates in Plaza's shared context: the current view's entities/classes
are registered for other views, and `Ctrl+Enter` opens Plaza's shared
search palette. A selected Card becomes an overlay node whose details show
its Card metadata and relationships; this is the first step toward the future
semantic Card view.

## Critical DSH constraints (do not re-learn these the hard way)

1. **A dependent plugin registers twice.** For KGV the Host declares
   `inject: ['plaza', 'tools', 'webServer']` (Plaza provider, thumbnail tool,
   and Host routes) and calls
   `ctx.plaza.registerProvider({ id, label, description, transform })`.
   Client: `inject: ['plazaClient']` +
   `ctx.plazaClient.register({ id, label, canvas, editor, openable, hideConfigSave })`. Both ids are
   `'kgv'`.
2. **Chunks, not one file.** The client half is split into package-local
   chunks loaded via `require.async('./client.<name>.js')`. Each chunk is a
   `window.__ModuleLoader__.load({ id, chunk: 'client.<name>.js', factory })`
   script and must sit next to `client.js`. Pure chunks never call `require` or
   dynamic `import()` — inject heavy loaders from `client.js`.
3. **Static bundle client half** — only the shared `react` and `react-dom`
   modules (the latter for the explorer's `<body>` portal); everything else is
   `React.createElement` + theme tokens (`var(--dsw-alias-*)`). sigma.js,
   graphology, forceatlas2, and N3.js are loaded via dynamic `import()` of
   pinned CDN URLs in `client.js`, never `require`.
   Numeric px `font-size`/`line-height` use
   `calc(<px> * var(--dsw-plaza-font-scale, 1))` so Plaza's Appearance → Font
   size setting scales KGV.
4. **sigma@3.0.0 bundles only the `circle` node program and the `arrow`/`line`
   edge programs.** Do not set `diamond`/`square`/`dashed`/`dotted`/etc. —
   those programs are absent and will break rendering.
5. **sigma.js colors are concrete** — its WebGL/canvas renderers cannot use CSS
   custom properties, so `readToken()` resolves theme tokens at render time.
6. **Cross-origin fetches need CORS.** jsDelivr and `raw.githubusercontent.com`
   both send `access-control-allow-origin: *`.
7. **Cleanup is mandatory** — `engine.destroy()` (which calls `sigma.kill()`) in
   the canvas effect cleanup, and the `plaza.register` disposer in `ctx.effect`.
8. **N3.js format keys are matched by their last word** — pass `'text/n3'`
   (Turtle + N3) or `'application/n-triples'`; `detectFormat` auto-selects.
9. **RDF is a multigraph** — the adapter builds a `MultiDirectedGraph`;
   parallel predicates between the same nodes are legal.
10. **Open uses workspaceFiles; the editor explorer uses the terminal.** Plaza's
    Open dialog starts in the current Plaza workspace and passes the chosen
    path to the canvas's `registerOpenFile` handler. The manifest must inject
    `@deepseek-ai/dsh-api-workspace-files`,
    `@deepseek-ai/dsh-api-remotes`, and `@deepseek-ai/dsh-api-terminal-controller`,
    and the client must inject `remote`, `remote:workspaceFiles`, and
    `remote:terminal`. Configuration JSON is read with
    `remote.workspaceFiles.readBytes(sessionId, { path }, {}, signal)`; raw RDF
    from Open is resolved with
    `remote.workspaceFiles.stat(sessionId, { path }, signal)` and loaded through the
    Host streaming parser. The editor's **RDF data** explorer runs `ls`/`find`
    through `remote.terminal` so it can browse any readable directory, not only
    the Session or Plaza workspace; the picked absolute path loads through the Host
    streaming parser.
    Graph configuration files live in the Plaza workspace configured in Plaza
    settings; KGV does not own a workspace path.
11. **Shared context and Card overlay.** KGV registers the current visible
    entities/classes with `plaza.shared.register('kgv:<tabId>', ...)` and opens
    the Plaza palette with `plaza.search.open({ onSelect })` on Ctrl+Enter.
12. **Configuration source links.** `parseConfigDocument(document, { baseDir })`
    resolves a relative local RDF `url` against the configuration file's
    directory. KGV's `openFile` passes `parentPath(path)` as `baseDir`, so a
    workspace config can reference `../kgs/graph.ttl` with `serverLoad: true`;
    raw RDF source data may live beside the workspace in the assets directory.
    Card results are merged into the rendered graph view as overlay nodes
    (`cardOverlayRef`) with their Card metadata and relationships shown in the
    selected-node details. Entity/class results add/select a node overlay.
    The overlay is session state for now; persisting it belongs to the future
    semantic-view design (see dsh-plaza `docs/CARD_MODEL.md`).

## Where things live

| File | Purpose |
|---|---|
| `index.js` | Host half: registers the `kgv` provider + `kgvTransform` (corpora), the `kgv_set_node_thumbnail` tool, the `/api/kgv-thumbnails` route, and the `/api/kgv-source` source-fetch + streaming-parse routes. |
| `src/thumbnail-helpers.js` | Host-side thumbnail helpers (cache/upload/persist), unit-tested without DSH. |
| `src/client.js` | Browser entry: per-tab store, React canvas/editor, RDF data field + filesystem file explorer, chunk loaders, registration. |
| `src/client.config.js` | Chunk: normalizes an imported JSON configuration (metadata + RDF URL; direct or Plaza-saved envelope). |
| `src/client.rdf.js` | Chunk: RDF parsing + raw `KnowledgeGraph` build (layer 1). |
| `src/client.ontology.js` | Chunk: ontology extraction / classification / hierarchy (layer 2). |
| `src/client.semantic.js` | Chunk: summarization + semantic LOD + filtering (layer 3). |
| `src/client.slicing.js` | Chunk: multi-resolution slicing engine — semantic/structural/summarize/SPARQL/SHACL/OWL strategies + in-place cluster expansion. |
| `src/client.engine.js` | Chunk: sigma.js renderer + graphology build/layout seams (layer 4). |
| `src/source-cache.js` | Host-side RDF source fetch + disk cache (`~/.dsh/kgv-source-cache`), unit-tested without DSH. |
| `src/rdf-loader.js` | Host-side streaming RDF parser + bounded `KnowledgeGraph` build + index cache (`~/.dsh/kgv-index-cache`); `n3` + `rdfxml-streaming-parser` are Host runtime deps. |
| `cordis.patch.yml` | Loader patch that inserts the `kgv` row. |
| `package.json` | Manifest (`dsh.bundle.patch` + `dsh.client` + chunk files + `engines.dsh`). |
| `locale/*.json` | Display metadata (`meta.title` / `meta.description`). |
| `icon.svg` | Panel icon. |
| `test/` | Node test harness + unit/functional tests (test-only devDeps). |
| `docs/WIKI.md` | FAQ, troubleshooting, glossary. |
| `docs/` | `ARCHITECTURE.md`, `DEVELOPMENT.md`, and the sole requirements record (`requirements/REQ-0.md`). |
| `../SKILL.md` | Orchestration and installation guide for the Plaza plugin family. |
| `../dsh-plaza/docs/TERMINOLOGY.md` | Shared Plaza/dependent-plugin vocabulary. |

## Extension cheatsheet

- **Change the demo data:** edit `DEFAULT_RDF_URL` / `EXAMPLE_ONTOLOGY_TTL` in
  `src/client.rdf.js`.
- **Import configuration:** Plaza's Open button accepts a JSON file (see
  below) or a raw RDF file by extension. The JSON may carry `metadata` plus `url` (or
  `rdfUrl` / `rdf_url` / `rdf`), optional `format`, `serverLoad`, and
  `serverLimit`; a Plaza-saved configuration envelope (`data` with the
  provider record) is also accepted. The imported metadata is persisted as
  `record.metadata` and shown in the editor.
- **Load raw RDF:** type/paste an `http(s)` URL or local path into the editor's
  **RDF data** field, or press **Browse files** to use the filesystem explorer
  (it can type any folder path and browse anywhere the Session terminal can).
  Local paths stream through the Host parser automatically.
- **Add a graph engine:** implement the portable `render(view, options)` /
  `fit()` / `destroy()` seam in `src/client.engine.js` (plus the optional
  selection, color, thumbnail, capture, and position methods the canvas uses),
  register it in `KG_ENGINE_REGISTRY`, and select it in the canvas.
- **Add an RDF parser:** implement `parse(text, { format, baseIRI })`, register
  it in `createRdfParsers`, and route the store's `load`.
- **Add a semantic level:** add a `state.level` branch in
  `src/client.semantic.js` `selectView`.
- **Change the import config shape:** edit `src/client.config.js` and
  `test/config.test.mjs`; the canvas open handler consumes
  `parseConfigDocument()`'s result and passes `{ baseDir: parentPath(path) }`
  for relative local source resolution.
- **After any change:** `plugin_manager` `set_plugin` with
  `target: 'include:kgv'`, `enabled: true` to recompose (toggle `false` then
  `true` to force a client-bundle re-read), then hard-refresh, click **Open
  Plaza**, open **+ → Knowledge Graph**, and watch the browser console for
  `dsh-kgv:` log/error lines.

## Testing

```sh
cd test && npm install && node --test
```

The NCIt streaming tests use `PLAZA_WORKSPACE` (default: the shared
`assets/plaza-example-workspace` directory) for the workspace and
`PLAZA_ASSETS` (default: its parent) for raw source data.

`test/harness/load-chunk.mjs` materializes a chunk's factory in Node; the pure
layers are unit-tested without a browser, and `test/integration.test.mjs` runs
the full pipeline over the real `timbl-card.n3`.
