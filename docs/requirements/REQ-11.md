# REQ-11 — Graph configurations in the Plaza workspace

## Summary

Use the Plaza-level workspace as the directory for Knowledge Graph
configuration files, and resolve relative local RDF source paths against the
configuration file's directory.

## Motivation

The workspace is now owned by Plaza and shared by its views. KGV configuration
files should live there instead of requiring a private save path, and those
configs should be able to link raw RDF sources stored beside them without
hard-coded machine paths.

## Behaviour

- Graph configuration JSON files live in the current Plaza workspace (set in
  Plaza settings). Plaza's Open dialog starts in that workspace, so a config
  is imported directly from it.
- KGV does not have its own workspace path; the Save configuration row remains
  hidden for KGV.
- `parseConfigDocument(document, { baseDir })` resolves a relative local RDF
  `url` against `baseDir`. KGV passes the configuration file's parent directory
  when reading a config through Plaza Open.
- A relative local source still requires `serverLoad: true`; HTTP(S) URLs are
  unchanged. Example: a config at the workspace root may use
  `"url": "../kgs/graph.ttl"` when raw RDF lives in the surrounding assets
  directory.
- The example workspace contains `ncit.json` and `aparcamientos.json`
  referencing `../kgs/ncit.owl` and `../kgs/aparcamientos-with-links.ttl`;
  those raw files stay outside the workspace under `assets/kgs/`.

## Design notes / constraints

- The config parser stays pure: path handling is a small string helper, and no
  Node `path` module is imported into the browser chunk.
- Raw RDF can still be opened directly through the Open dialog or the editor's
  filesystem explorer; this requirement only changes config source linking.

## Acceptance criteria

- [x] Graph config files live in the shared Plaza workspace.
- [x] Relative local RDF source URLs resolve against the config directory.
- [x] KGV has no own workspace path.
- [x] Example workspace configs link raw RDF files by relative path.
- [ ] Visual confirmation in the running GUI.

## Status

in-progress (implementation complete; awaiting visual confirmation)
