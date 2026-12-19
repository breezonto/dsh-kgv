# REQ-8 — Import KG configuration with Plaza's Open button

> **Revision note:** [REQ-9](REQ-9.md) restores the editor **RDF data** field
> and adds a filesystem file explorer. JSON configuration import through
> Plaza's **Open** button remains, and **Open** now also accepts raw RDF files.

## Summary

Add configuration import to Plaza's top-bar **Open** button. The chosen JSON
file supplies graph metadata and the RDF URL; the graph loads immediately. It
replaces the right-panel RDF source URL input, which is removed.

## Motivation

Knowledge-graph sources are prepared with their metadata as JSON
configuration. Typing a URL into the editor could not carry that metadata and
left the source stored only as a loose URL. Plaza already has a top-bar Open
file picker for the active data view, so KGV can consume its configuration
files there and keep the right panel for graph controls.

## Behaviour

- The Knowledge Graph view registers as openable, enabling Plaza's top-bar
  **Open** button for it.
- Choosing a JSON configuration reads the file, extracts its metadata and RDF
  URL (plus optional format, server-load, and server-limit settings), persists
  the metadata, and loads the RDF source immediately.
- A minimal configuration is:

  ```json
  {
    "metadata": { "title": "Example" },
    "url": "https://example.org/graph.ttl"
  }
  ```

  `rdfUrl`, `rdf_url`, `rdf`, `graphUrl`, `sourceUrl`, `source_url`, a nested
  `source` / `rdf` / `graph` object, and metadata-held URLs are accepted too.
- A configuration saved by Plaza's **Save configuration** (its provider record
  wrapped in `data`) can be re-imported; its record and view state are restored
  before the RDF source is loaded.
- The imported metadata is stored as `record.metadata` and shown read-only in
  the editor under **Configuration metadata**.
- The provider sets Plaza's `hideConfigSave: true`, so the Save configuration
  path input at the top of the right sidebar is not rendered for the Knowledge
  Graph view.
- The right-panel **RDF source** URL input, its Browse button, and its hidden
  local-file input are removed. A short hint points to Plaza's Open button.
- Format, server-load, server-limit, and the **Load** / **Load example
  ontology** controls remain available for re-loading the imported source.
- Invalid JSON, missing URLs, and RDF load failures keep Plaza's Open dialog
  open and show the error.

## Design notes / constraints

- The import parser is the pure chunk `src/client.config.js`
  (`parseConfigDocument`), unit-tested without a browser.
- The canvas registers `registerOpenFile`; it reads the selected path with
  `remote.workspaceFiles.readBytes(sessionId, path, {}, signal)`. The manifest
  therefore injects `@deepseek-ai/dsh-api-workspace-files` and
  `@deepseek-ai/dsh-api-remotes`, and the client injects `remote` and
  `remote.workspaceFiles`.
- Source fields from the configuration take precedence over fields in an
  imported saved record; stale inline/file fields are cleared so the graph
  loads from the configuration URL.
- Metadata is part of the persisted Plaza record and survives tab/session
  switches.

## Acceptance criteria

- [x] Plaza's Open button is enabled for Knowledge Graph and imports a JSON
  configuration.
- [x] The configuration's RDF URL is loaded immediately.
- [x] Configuration metadata is persisted and displayed in the editor.
- [x] The old RDF source URL input is removed from the right panel.
- [x] Plaza's Save configuration path row is hidden for the Knowledge Graph view.
- [x] A Plaza-saved configuration can be re-imported.
- [x] Pure parser tests cover direct configs, aliases, saved envelopes,
  metadata fallback, local-path validation, and invalid inputs.
- [ ] Visual confirmation in the running GUI.

## Status

in-progress (implementation and Node tests complete; awaiting visual
confirmation)
