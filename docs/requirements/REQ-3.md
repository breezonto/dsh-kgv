# REQ-3 — Readability + multi-hop revisions (user feedback)

## Summary

Fix edge-label clutter, brighten edges/labels for the deep-dark theme, and add
configurable multi-hop neighbourhood expansion.

## Motivation

User-reported issues after the `REQ-2` delivery:

1. Many edge labels clumped together between aggregated class nodes.
2. Edges were too dark to read on the deep dark gray background.
3. The entity focus was too sparse (single hop); users want multi-hop
   expansion with a configurable maximum.

## Acceptance criteria

- **Edge-label de-clutter.** Aggregate / hierarchy / type edges render no label
  (only `direct` edges carry a predicate label), and parallel `direct` edges
  between the same node pair are merged into a single edge (`pred ×N`), so
  parallel predicates no longer overlap. ✅
- **Node-label de-clutter (zoom-aware).** sigma's label grid is coarsened
  (`labelGridCellSize: 150`), reducing overlapping node labels at the current
  zoom to at most one per 150px cell; the focused node's label is always kept
  via the `forceLabel` attribute. ✅
- **Light-on-dark edges.** Edge colors are hard-coded light (`direct` `#b9c4d6`,
  `aggregate` `#7cc4ff`, `hierarchy` `#a5b4cc`, `type` `#8b9bb4`) and node/edge
  label text is near-white (`#e8edf5`), regardless of theme tokens. ✅
- **Multi-hop.** `entityView` expands breadth-first out to `state.maxHops`
  (default 2), with a ghost frontier at `maxHops + 1`. ✅
- **Configurable.** A **Display → Max hops** numeric input (1–6) in the editor
  sets `viewState.maxHops`; clicking a ghost bumps it by one (capped). ✅
- **Regression-safe.** Unit tests updated and extended (27/27 passing). ✅

## Design notes / constraints

- Edge labels are suppressed at the `edgeAttrs` layer (empty `label`), not by
  disabling `renderEdgeLabels`, so `direct` edges keep their predicate labels.
- `maxHops` replaces the v1 `expandedIds` mechanism throughout the semantic
  layer and the per-tab store; `advanceFocus`/`goUp` reset it to the default.
- The light palette is deliberately theme-independent: the user's background is
  always deep dark gray, so light colors take priority over package defaults.

## Status

done
