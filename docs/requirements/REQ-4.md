# REQ-4 — Sharper rendering + multi-node selection

## Summary

Make node/edge/text rendering crisper and higher-contrast, and add multi-node
selection (Shift/Ctrl+click) with relationship inspection.

## Motivation

User feedback: the WebGL rendering looked slightly blurred at borders, and
there was no way to select several nodes to inspect the relationships between
them.

## Acceptance criteria

- **Sharper rendering.** `antiAliasingFeather: 0` removes the soft WebGL edge
  feather so node/edge borders render crisp against the dark background. ✅
- **Multi-select.** Shift/Ctrl+click toggles nodes into a selection set;
  plain click and navigation clear it. ✅
- **Relationship display.** With ≥2 selected nodes, the engine emphasizes the
  selected nodes and labels only the direct edges between selected pairs (the
  count `×N` when parallel); all other nodes/edges are dimmed. A top-left card
  lists each pair and its full relationship details. ✅
- **Default label policy.** With no selection, relationship (edge) labels are
  hidden entirely — only node labels render. ✅
- **Tests.** Added `relationshipsBetween` unit tests (30/30 passing). ✅

## Design notes / constraints

- Edge labels are now produced **only** by the selection `edgeReducer`: the
  `edgeAttrs` layer stores `label: ''` plus `relationLabel` / `count` /
  `predicate` / `kind` on each direct edge, so the reducer can reconstruct
  `pred` (single) or `×N` (parallel) on demand.
- Multi-select uses sigma's `clickNode` payload `event.original` (the DOM
  MouseEvent) to read `shiftKey` / `ctrlKey` / `metaKey`.
- `relationshipsBetween(kg, ontology, selectedIds)` is a pure semantic-layer
  function that groups object-property triples by unordered pair and excludes
  `rdf:type`; it powers the top-left card from the raw graph (so parallel
  predicates that were visually merged are still listed in full).

## Status

done
