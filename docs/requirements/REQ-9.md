# REQ-9 — Restore the RDF data slot with a filesystem file explorer

## Summary

Restore a visible **RDF data** field in the Knowledge Graph editor and add a
filesystem-wide file explorer. Raw RDF files can be loaded directly again,
while Plaza's top-bar **Open** button continues to import JSON configurations
and also accepts raw RDF files.

> **Revision:** the first implementation of the explorer was scoped to the
> Session workspace through `workspaceFiles.list`. The explorer now uses the
> Session terminal (`ls`/`find`) so it can browse every readable folder on the
> Host, like Plaza's Open picker, and its path field can be typed directly.

> **Render-crash revision:** loading a new source clears the persisted
> `viewState`/`viewStateSource` (stale navigation from the previous source),
> sets `loadedAt`, caps the explorer listing at 2000 rows, and wraps the KGV
> canvas/editor in a local render-error boundary that shows the failing stack
> instead of blanking Plaza.

## Motivation

REQ-8 removed the right-panel source field so every load had to go through a
JSON configuration. That made it impossible to open a raw `.ttl` / `.n3` /
`.owl` file from the editor, and authors without a configuration file could no
longer see where a source is entered. The editor needs a first-class RDF data
slot plus a way to find a file without typing its path.

## Behaviour

- The editor shows an **RDF data** field with:
  - an input accepting an `http(s)` URL or a local filesystem path;
  - a **Browse files** button that opens a modal file explorer.
- The explorer lists the Host filesystem through the Session terminal
  (`remote.terminal`), supporting:
  - an editable absolute path field (relative paths resolve from the current
    folder; `~` resolves to Home);
  - Home / Up navigation, directories-first ordering, and error fallback;
  - recursive file search under the current folder;
  - an optional **Hidden** toggle;
  - selecting an RDF file returns its absolute path and starts the load.
- The explorer is not limited to the workspace; `/home/.../repository.ttl` and
  other readable paths can be picked or typed directly.
- Choosing a file fills the RDF data field, marks the source for Host streaming
  (`serverLoad`), and loads immediately; the selected file name is persisted in
  `record.fileName`. The picked path is used as-is, without a workspace
  containment check.
- Local filesystem paths entered manually load through the Host streaming
  parser automatically, so a path works without first ticking **Load on the
  server**. `http(s)` URLs keep the previous browser/server-load behavior.
- When an in-memory example is loaded the field is empty; pressing **Load**
  reloads that example.
- Plaza's top-bar **Open** button continues to import JSON configurations and
  now also loads a raw RDF file when its extension is `.ttl`, `.turtle`, `.n3`,
  `.nt`, `.trig`, `.rdf`, `.rdfxml`, `.owl`, or `.xml`. Raw files are
  streamed from the Host; JSON-language features (metadata/view-state restore)
  remain config-only.

## Design notes / constraints

- The explorer uses `remote.terminal` (`create`/`attach`/`close`) to run
  `ls -1p --color=never` and a bounded `find` (pruning `.git`, `node_modules`,
  `.venv`, `.cache`, `__pycache__`, `models`). The manifest injects
  `@deepseek-ai/dsh-api-terminal-controller`, and the client injects
  `remote.terminal`.
- Listing and search are not workspace-confined; a readable path anywhere on
  the Session's execution host can be browsed and loaded. The Host streaming
  route remains the loader, so large files are still parsed in chunks.
- Path helpers (`basename`, absolute join/parent) and the raw-RDF extension
  check live in `src/client.js` beside the existing entry helpers.
- The explorer dialog portals to `document.body` through the shared
  `react-dom` module so it is not confined to Plaza's editor stacking context.

## Acceptance criteria

- [x] The editor has a visible **RDF data** input and **Browse files** button.
- [x] Browse opens a filesystem-wide file explorer with directory navigation,
  an editable path, and search.
- [x] Selecting a file loads it as RDF through the Host streaming parser.
- [x] A manually entered local path loads through the Host streaming parser.
- [x] Plaza's top-bar **Open** loads raw RDF files by extension while keeping
  JSON configuration import.
- [x] A readable path outside the workspace (for example
  `/home/breezonto/workspace/warhammer/graphdb/repository.ttl`) loads either
  from the RDF data field or the explorer.
- [ ] Visual confirmation in the running GUI.

## Status

in-progress (implementation complete; awaiting visual confirmation)
