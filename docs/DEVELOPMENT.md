# dsh-kgv — Development Guide

## Requirements

- DeepSeek Harness `^0.2.3-alpha.2`.
- The `dsh-plaza` plugin installed and enabled.
- A running DSH profile with the Web GUI.
- Browser internet access (sigma.js, graphology, forceatlas2, N3.js, and the
  RDF source are fetched from CDN/URLs).
- No build step: the bundle is plain JavaScript files.

## Install (local bundle)

1. Install **dsh-plaza** first.
2. In DSH: **Settings → Plugins → Add plugin**, choose this directory.
3. Or via the plugin manager: `install_bundle` with this directory as `target`.

## Debug loop (fast iteration)

1. Edit `client.js`, `index.js`, `package.json`, locale files, or the patch.
2. Re-compose the plugin: `plugin_manager` `set_plugin`,
   `target: 'include:kgv'`, `enabled: true`. (`application: applied` is the
   authoritative signal.)
3. Refresh the page, open **Plaza** → **Knowledge Graph**, and watch the
   browser console (`F12 → Console`) for `dsh-kgv:` log/error lines.

If the browser has not picked up the change, hard-refresh it (client HMR only
rebuilds while the dev watcher runs).

## Manual test checklist

1. Open **Plaza** → the **Knowledge Graph** tab appears beside other data views.
2. On first open the canvas auto-loads the default FOAF card and shows a
   node/edge count badge plus a legend.
3. Hover a node — its neighborhood highlights; click a node — the highlight
   pins and a detail card shows the node's literal properties; click empty
   space to clear.
4. Edit the **RDF source URL** in the editor and click **Load** — the canvas
   re-renders and the summary updates.
5. Switch **Format** to `N-Triples` and load an `.nt` URL — parsing still works.
6. Click **Extract corpora** — the textarea shows the LLM-readable summary.
7. Leave Plaza and re-enter — the source URL and summary reload from Plaza's
   storage (and the canvas re-fetches the source).

## Adding another graph engine

1. In `client.js`, implement the `KnowledgeGraphEngine` shape next to
   `createSigmaEngine`:

   ```js
   function createCytoscapeEngine(container, handlers) {
     return {
       async render(graph) { /* build + draw */ },
       fit() {},
       destroy() {},
     }
   }
   ```

2. Register it: `const KG_ENGINE_REGISTRY = { sigma: createSigmaEngine, cytoscape: createCytoscapeEngine }`.
3. Point the canvas at it: `KG_ENGINE_REGISTRY.cytoscape(hostRef.current, …)`.
   No other component changes are required.

## Adding another RDF parser

1. Implement `parse(text, { format, baseIRI }) → Promise<KnowledgeGraph>`.
2. Register it in `RDF_PARSER_REGISTRY`.
3. Route `fetchRdf` (or the editor's Load) to the new parser.

## Coding rules

- The client half is a single `window.__ModuleLoader__.load` factory; keep
  everything inside it. Only `require('react')` is allowed — graph/parser
  libraries load via dynamic `import()` of CDN URLs, never `require`.
- Register resources inside `apply` via `ctx.effect(...)` and return disposers.
- Build all markup with `React.createElement` (no JSX) and theme tokens
  (`var(--dsw-alias-*)`).
- Dispose the engine in the effect cleanup (`engine.destroy()`, which calls
  `sigma.kill()`).
- Pin the CDN versions; do not float `@3` / `@0` / `@1`.

## Useful verification facts

- `cordis_inspect` (Host) `Config.listConfigs` `{ name: '@local/dsh-kgv' }` →
  the `include:kgv` entry.
- `cordis_inspect` (Host) `Service.listService` `{ service: 'plaza' }` → the
  Plaza service contract.
- The kgv data view is not a slot: it registers into `plazaClient`, so verify
  it by opening Plaza in the browser (the Host `listProviders` route
  `GET /api/plaza` lists `kgv` once the provider is active).
- Storage unit on disk: `$DSH_HOME/storages/plaza.json` (owned by Plaza).
- CDN probes (should be `200`, `access-control-allow-origin: *`):
  - `https://cdn.jsdelivr.net/npm/sigma@3.0.0/+esm`
  - `https://cdn.jsdelivr.net/npm/graphology@0.25.4/+esm`
  - `https://cdn.jsdelivr.net/npm/graphology-layout-forceatlas2@0.10.1/+esm`
  - `https://cdn.jsdelivr.net/npm/n3@2.13.12/+esm`
- Demo data probe:
  `https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3`
  → `200`, `text/plain`, `access-control-allow-origin: *`.
