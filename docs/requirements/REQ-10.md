# REQ-10 — Shared context and Plaza Card search

## Summary

Participate in Plaza's shared entity/Card context and shared search palette.

## Behaviour

- The canvas registers the currently visible graph nodes (entities/classes)
  with `plaza.shared.register('kgv:<tabId>', ...)`.
- `Ctrl+Enter` opens `plaza.search.open({ onSelect })` on the graph canvas.
- Selecting a Card adds an overlay node to the rendered graph; the selected
  node details show the Card metadata and outgoing relationships.
- Selecting an entity/class adds or selects a node overlay.
- The overlay is merged into the current view without mutating the loaded RDF
  graph; hidden tabs keep their registered entities until the tab closes.

## Future

KGV is intended to become the semantic view of Cards and external linked data.
The Card overlay is the first step; persisting overlays, first-class Card nodes,
and external (for example Wikidata) reconciliation are documented in Plaza's
`docs/CARD_MODEL.md` and not implemented yet.

## Acceptance criteria

- [x] Current view entities/classes are searchable from KGD.
- [x] Canvas Ctrl+Enter opens Plaza's shared palette.
- [x] Card results add a node with metadata/relationships in the details panel.
- [ ] Visual confirmation in the running GUI.

## Status

in-progress (implementation complete; awaiting visual confirmation)
