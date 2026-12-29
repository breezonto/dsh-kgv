# REQ-8 — Configuration import and RDF source loading

## Summary

Use Plaza's header **Open** button to import JSON graph configurations or raw
RDF files, and keep the editor's **RDF data** field plus filesystem explorer
for loading raw sources directly.

## Behaviour

- The Knowledge Graph view registers as openable, enabling the Plaza header
  **Open** button.
- A JSON configuration supplies graph metadata and an RDF source (`url`, with
  `rdfUrl`, `rdf_url`, `rdf`, `graphUrl`, `sourceUrl`, `source_url`, nested
  `source`/`rdf`/`graph`, and metadata-held aliases accepted). Optional fields
  are `format`, `serverLoad`, and `serverLimit`.
- Importing a configuration persists `record.metadata`, shows it read-only under
  **Configuration metadata**, and loads the RDF source immediately. A
  configuration saved by Plaza's **Save configuration** (the provider record
  wrapped in `data`) is unwrapped and its record/view state restored.
- Invalid JSON, a missing URL, and RDF load failures keep Plaza's Open dialog
  open and show the error.
- **Open** also loads raw RDF files by extension: `.ttl`, `.turtle`, `.n3`,
  `.nt`, `.trig`, `.rdf`, `.rdfxml`, `.owl`, `.xml`. Raw loads stream from the
  Host; JSON metadata and saved view state apply only to configuration imports.
- The editor keeps an **RDF data** field accepting an `http(s)` URL or a local
  filesystem path, with a **Browse files** button.
- **Browse files** opens a modal explorer of the Host filesystem using the
  Session terminal:
  - editable absolute path (relative paths resolve from the current folder;
    `~` resolves to Home);
  - Home/Up navigation, directories-first ordering, and an error fallback;
  - recursive file search under the current folder;
  - optional **Hidden** toggle;
  - selecting an RDF file returns its absolute path and starts the load.
- Choosing a file fills the **RDF data** field, marks the source for Host
  streaming (`serverLoad`), and loads immediately; the selected file name is
  persisted in `record.fileName`. A manually entered local path also streams
  through the Host parser automatically.
- When an in-memory example is loaded, the field is empty; pressing **Load**
  reloads the example. The **Load example ontology** button remains available.
- KGV registers `hideConfigSave: true`, so Plaza's Save configuration row stays
  hidden. Graph configuration files live in the Plaza workspace; for a local
  RDF source, `url` may be an absolute path or a path relative to the
  configuration file (for example `../kgs/graph.ttl`), with `serverLoad: true`.

## Design notes / constraints

- Configuration parsing lives in the pure `src/client.config.js` chunk
  (`parseConfigDocument`). Relative local URLs are resolved against the
  configuration file's directory; Graph configuration files and source links
  are documented in REQ-11.
- Plaza's Open flow reads the chosen file through
  `remote.workspaceFiles.readBytes`; the manifest injects
  `@deepseek-ai/dsh-api-workspace-files` and `@deepseek-ai/dsh-api-remotes`,
  and the client injects `remote` and `remote.workspaceFiles`.
- The explorer uses `remote.terminal` (`create`/`attach`/`close`) to run
  `ls -1p --color=never` and a bounded `find` (pruning `.git`, `node_modules`,
  `.venv`, `.cache`, `__pycache__`, `models`). The manifest injects
  `@deepseek-ai/dsh-api-terminal-controller`, and the client injects
  `remote.terminal`. The dialog portals to `document.body` through the shared
  `react-dom` module.
- Explorer listings are capped at 2000 rows. Loading a new source clears the
  persisted `viewState`/`viewStateSource`, sets `loadedAt`, and wraps the KGV
  canvas/editor in a local render-error boundary that shows the failing stack
  instead of blanking Plaza.
- Local paths and raw RDF opened through Plaza's Open button use the Host
  streaming parser (`/api/kgv-source/parse`); no workspace containment check is
  applied to the filesystem explorer.

## Acceptance criteria

- [x] Plaza's Open button imports a JSON configuration and loads its RDF source.
- [x] Configuration metadata is persisted and displayed in the editor.
- [x] A Plaza-saved configuration can be re-imported.
- [x] Plaza's Open button loads raw RDF files by extension.
- [x] The editor has a visible **RDF data** field and **Browse files** button.
- [x] The explorer supports path editing, navigation, search, hidden entries,
  and loading a selected RDF file.
- [x] A manually entered local path streams through the Host parser.
- [x] KGV hides Plaza's Save configuration row.
- [x] Configuration files live in the Plaza workspace and relative local URLs
  resolve against the configuration file's directory.

## Status

done
