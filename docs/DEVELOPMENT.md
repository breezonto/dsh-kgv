# dsh-kgv — Development Guide

## Requirements

- DeepSeek Harness `^0.4.1-alpha.1`.
- The `dsh-plaza` plugin installed and enabled.
- A running DSH profile with the Web GUI.
- Browser internet access (sigma.js, graphology, forceatlas2, N3.js, and the
  RDF source are fetched from CDNs/URLs).
- No runtime build step: the bundle is plain JavaScript files (chunks).

## File layout

| File | Purpose |
|---|---|
| `index.js` | Host half: registers the `kgv` provider + `kgvTransform` (corpora), the `/api/kgv-thumbnails` route (upload/cache/serve + default-dir), and the `kgv_set_node_thumbnail` tool. |
| `src/thumbnail-helpers.js` | Host-side thumbnail helpers (default `~/.dsh/thumbnails`, cache/upload/persist) + the `kgv_set_node_thumbnail` tool logic. |
| `src/client.js` | Browser entry: per-tab store, React canvas/editor, RDF data field + filesystem file explorer, chunk loaders, registration. |
| `src/client.config.js` | Chunk: imported JSON configuration normalization (metadata + RDF URL). |
| `src/client.rdf.js` | Chunk: RDF parsing + raw `KnowledgeGraph` build (layer 1). |
| `src/client.ontology.js` | Chunk: ontology extraction / classification / hierarchy (layer 2). |
| `src/client.semantic.js` | Chunk: summarization + semantic LOD + filtering (layer 3). |
| `src/client.slicing.js` | Chunk: multi-resolution slicing engine + cluster expansion. |
| `src/client.engine.js` | Chunk: sigma.js renderer + graphology build/layout seams (layer 4). |
| `src/source-cache.js` | Host-side RDF source fetch + disk cache (`~/.dsh/kgv-source-cache`). |
| `src/rdf-loader.js` | Host-side streaming RDF parser + bounded `KnowledgeGraph` build + index cache. |
| `cordis.patch.yml` | Loader patch that inserts the `kgv` row. |
| `package.json` | Manifest (`dsh.bundle.patch` + `dsh.client` + chunk files + `engines.dsh`). |
| `locale/*.json` | Display metadata. |
| `icon.svg` | Panel icon. |
| `test/` | Node test harness + unit/functional tests (`test/package.json` holds devDeps). |
| `docs/` | Architecture, this guide, requirements change log. |

## Install (local bundle)

1. Install **dsh-plaza** first.
2. `plugin_manager` `install_bundle` with this directory as `target`, then
   `set_plugin` `target: 'include:kgv'`, `enabled: true` — or **Settings →
   Plugins → Add plugin**.

## Debug loop (fast iteration)

1. Edit any file above.
2. Re-compose: `plugin_manager` `set_plugin` `target: 'include:kgv'`,
   `enabled: true`. (`application: applied` is the authoritative signal. To
   force the client bundle re-read when only `src/client.js`/chunks changed, toggle
   `enabled: false` then `true`.)
3. **Important:** package-local chunks are cache-busted by the *entry* rev
   (`src/client.js`), not their own mtime. If you only change a `client.*.js`
   chunk, also touch `src/client.js` (e.g. edit a comment) so the entry rev
   bumps and the browser refetches the changed chunk — otherwise it keeps
   serving the old cached chunk and the change appears to "do nothing".
4. Hard-refresh the page, open **Plaza** → **Knowledge Graph**, and watch the
   browser console (`F12 → Console`) for `dsh-kgv:` log/error lines.

## Testing

Pure chunks are unit-tested headlessly with Node's built-in runner:

```sh
cd test && npm install && node --test
```

- `test/harness/load-chunk.mjs` evaluates a chunk's
  `window.__ModuleLoader__.load` registration in the current realm and
  materializes its factory with a strict `require` stub.
- `test/rdf.test.mjs`, `ontology.test.mjs`, `semantic.test.mjs`,
  `engine.test.mjs`, `config.test.mjs`, `entry.test.mjs` — unit + smoke tests.
- `test/integration.test.mjs` — real `timbl-card.n3` → n3 → ontology → LOD →
  graphology build + layout (skips cleanly offline).

The `graphology` and `graphology-layout-forceatlas2` devDependencies are
**test-only** (the browser half loads them from CDN). `n3` and
`rdfxml-streaming-parser` are **Host runtime dependencies** (pure JS, no native
build) used by `src/rdf-loader.js` to stream-parse documents server-side; they
are also devDependencies so the tests can inject the same modules.

## Manual test checklist

1. From the chat browser tab, click **Open Plaza**, then click **+** in the
   Plaza header and choose **Knowledge Graph**.
2. First open auto-loads the FOAF card and shows an **overview** of classes
   (green) with hierarchy + aggregated edges, a breadcrumb, badge, and legend.
   The Tim Berners-Lee demo thumbnail is seeded once: it is downloaded, cached
   into the **Thumbnails directory**, and persisted as a normal (removable)
   record entry.
3. **Single-click** a node focuses it (highlight, node positions stay fixed);
   **double-click** a class drills into its **instances** (blue) and boundary
   classes, and double-click an instance opens its **neighbourhood** (multi-hop,
   light edges on the dark background).
4. Set **Display → Max hops** in the editor to expand more/fewer relationship
   hops; double-click a ghost neighbour to expand one more hop; use the
   breadcrumb / back button to navigate up.
5. **Shift/Ctrl+click** nodes to multi-select and inspect their relationships
   (labels appear on edges between selected pairs; a top-left card lists each
   pair's full relationship details). Click empty space to clear the selection.
6. In the editor: **Load example ontology** shows `Person`/`Student`/`Professor`
   hierarchy; filters narrow the canvas.
7. In the editor's **Node colors / Link colors** palette, change a node or edge
   kind's color (it updates the graph immediately and persists); **Reset**
   restores the defaults.
8. Set **Plaza settings → Workspace** to the example workspace, then import
   `ncit.json` or `aparcamientos.json` with Plaza's header **Open** button
   (its dialog starts in the workspace). The config's relative `url` resolves
   against the config file's directory. Switch **Format** to `N-Triples` and
   press **Load** to re-load the imported URL with that format. Then test raw RDF: type an `http(s)` URL or
   local path in the editor's **RDF data** field and press **Load** (local paths
   stream on the Host), press **Browse files** and pick an RDF file from the
   filesystem explorer (including outside the workspace), and choose a raw RDF
   file through Plaza's **Open** button.
9. **Extract corpora** shows the LLM-readable summary (now includes the
   ontology).
10. Select a node → its top-left card shows a **Thumbnail** row: **Upload image**
    (local file) or **URL** caches the image to the **Thumbnails directory**
    (defaults to `~/.dsh/thumbnails` when left blank — the host creates it) and
    renders it on the node; the directory actually used is written back into the
    field.
11. Have the Agent set a thumbnail: it web-searches for an image and calls the
    `kgv_set_node_thumbnail` tool, which downloads and caches the image to the
    directory (auto-created, default `~/.dsh/thumbnails`), persists that
    directory into the tab's "Thumbnails directory" field, and renders it.
12. Leave Plaza and re-enter — the source and summary reload from storage.
13. With a graph loaded, press **Ctrl+Enter** on the canvas. Plaza's shared
    palette opens; the current view's entities/classes are searchable, and
    Cards from a Workbench tab or an Ontology Documents tab appear in the
    **Cards** filter.
14. Select a Card result: an overlay node appears in the graph; select it and
    confirm its details show the Card metadata and relationships. Select an
    entity/class result and confirm it is selected or overlaid.
15. Switch to another Plaza tab and close the KGV tab: its registered entities
    disappear from the other tab's shared search. Switching away without
    closing keeps them searchable.

## Adding another graph engine

1. In `src/client.engine.js` (or a new `client.<name>.js` chunk), implement the
   portable `render(view, options)` / `fit()` / `destroy()` seam; add the
   optional selection, color, thumbnail, capture, and position methods when
   the canvas needs them.
2. Register it in `KG_ENGINE_REGISTRY`.
3. Point the canvas's `loadEngineApi` at the new adapter. No other component
   changes.

## Adding another RDF parser

1. Implement `parse(text, { format, baseIRI }) → Promise<KnowledgeGraph>`.
2. Register it in `createRdfParsers` (or a new registry) and route the store's
   `load`.

## Adding another semantic level

1. Add a `state.level` branch in `src/client.semantic.js` `selectView`, returning a
   `RenderView` (`nodes` with `kind`, `edges` with `kind`).
2. Wire navigation in `advanceFocus` / `goUp` and the canvas handlers.

## Adding another slicing strategy

1. In `src/client.slicing.js`, implement `strategy(kg, ontology, params, options)`
   returning a `RenderView` (`{ nodes, edges, meta }`), using `clusterNode` for
   any expandable aggregate (with `members` so `expandSlice` works).
2. Register it in `SLICE_STRATEGY_REGISTRY` and add a label in `STRATEGY_LABELS`.
3. Add its label to `SLICE_LABELS` in `src/client.js` and its params to the
   editor's `sliceParamsFields` + `normalizeSliceParams`.
4. Optional: add a `cluster`/`group` edge/axis color in `client.engine.js` if the
   strategy emits a new edge kind.

## Coding rules

- Each chunk is a single `window.__ModuleLoader__.load({ id, chunk, factory })`
  script. Pure chunks never call `require` or dynamic `import()` — inject
  loaders from `src/client.js` (browser) or the test harness (Node).
- Only the shared `react` and `react-dom` modules are baseline (`react-dom`
  for portals); libraries load via dynamic `import()` of pinned CDN URLs (in
  `src/client.js` only).
- Register resources inside `apply` via `ctx.effect(...)` and return disposers.
- Build markup with `React.createElement` (no JSX) and theme tokens
  (`var(--dsw-alias-*)`). Dispose the engine in effect cleanup.
- Pin CDN versions; do not float `@3` / `@0` / `@1`.
- sigma@3.0.0 bundles only `circle` nodes and `arrow`/`line` edges — do not set
  other node/edge types. The arrow head is customized via
  `createEdgeArrowProgram({ lengthToThicknessRatio, widenessToThicknessRatio })`,
  imported from sigma's `rendering` subpath (not re-exported by the main bundle).

## Useful verification facts

- `plugin_manager` `list_bundles` → `@local/dsh-kgv` `enabled: true`.
- `cordis_inspect` (Host) `Config.listConfigs` `{ name: '@local/dsh-kgv' }` →
  the `include:kgv` entry (its `status` is `absent` because the plugin declares
  no Config schema — this is normal).
- The kgv data view is not a slot: it registers into `plazaClient`, so verify by
  opening Plaza (the Host `GET /api/plaza` lists `kgv` once the provider is
  active; provider metadata persists in `$DSH_HOME/storages/plaza.json`).
- CDN probes (should be `200`, `access-control-allow-origin: *`):
  - `https://cdn.jsdelivr.net/npm/sigma@3.0.0/+esm`
  - `https://cdn.jsdelivr.net/npm/sigma@3.0.0/rendering/dist/sigma-rendering.esm.js`
  - `https://cdn.jsdelivr.net/npm/graphology@0.25.4/+esm`
  - `https://cdn.jsdelivr.net/npm/graphology-layout-forceatlas2@0.10.1/+esm`
  - `https://cdn.jsdelivr.net/npm/n3@2.13.12/+esm`
- Demo data probe:
  `https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3`
