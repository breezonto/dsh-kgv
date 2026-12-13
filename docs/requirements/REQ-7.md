# REQ-7 — Streaming RDF load (eliminate the file-size cap)

## Summary

Remove the artificial file-size caps and load RDF documents **in chunks / by
streaming** instead of materializing the whole document as a string. A Host-side
streaming parser ingests local filesystem paths and http(s) URLs quad-by-quad,
bounds the in-memory graph with a configurable **quad limit** (not a byte cap),
and caches the parsed index to disk so repeat loads are instant.

## Motivation

The browser could previously only load RDF by first reading the entire document
into a JavaScript string (V8 strings break near 512 MiB) and then parsing it
whole. A hard `MAX_FILE_SIZE` check (200 MiB) rejected large files outright. An
811 MB ontology such as `ncit.owl` (13.2M lines) is therefore impossible to load
client-side. Streaming on the Host removes both the string bottleneck and the
cap, and supports local filesystem paths that the browser cannot read directly.

## Acceptance criteria

- **No byte-size cap.** The client `MAX_FILE_SIZE` rejection is removed; the
  Host `maxBytes` guard is bypassed by the streaming path. ✅
- **Streaming parse.** `src/rdf-loader.js` streams a source through
  `n3.StreamParser` (Turtle/N-Triples/TriG) or `rdfxml-streaming-parser`
  (RDF/XML `.owl`/`.rdf`) — the document is never held whole in memory. ✅
- **Partial/chunked load.** A configurable `limit` (quad prefix) bounds how much
  is ingested; the load stops early and reports `truncated`. ✅
- **Disk index cache.** The bounded result is cached as JSON under
  `~/.dsh/kgv-index-cache`, keyed by `source + format + limit`. ✅
- **Client wiring.** A "Load on the server" toggle + quad-limit field loads a
  local path or URL through `POST /api/kgv-source/parse` and renders the parsed
  graph. ✅
- **Tests.** `test/rdf-loader.test.mjs` streams Turtle and a bounded prefix of
  `ncit.owl` (90/90 passing). ✅

## Design notes / constraints

- `n3` and `rdfxml-streaming-parser` are now **Host runtime dependencies** (pure
  JS, no native build). The browser half is unchanged: it still loads sigma.js /
  graphology / N3.js from CDN for the small/medium client-parsed path.
- The quad `limit` is a soft prefix bound, not a file-size cap: the file is
  streamed fully, but only `limit` quads are materialized into the in-memory
  graph. The default is 200 000 (adjustable 1 000–5 000 000).
- RDF/XML reification-heavy prefixes (like NCIt's annotation metadata) can yield
  many triples early; the ontology classes appear deeper in the stream, so a
  higher `limit` captures more of the class hierarchy.

## Known limitation

The streaming loader always parses **from the top of the file and stops after
the first `limit` quads**. It therefore only ever materializes a fixed *prefix*
of the document:

- Triples at position `limit + 1` and later are never ingested into any view.
- Raising `limit` only lengthens that prefix — it never reaches into the middle
  or end of the file.
- Concretely, `ncit.owl` (~13M triples, ~300k classes) can currently only show
  the head of the file (e.g. ~9.8k classes at `limit = 300 000`); the vast
  majority of the ontology is unreachable.

## Future work

1. **Offset paging (cheap, fits the current design).** Add an `offset` parameter
   beside `limit` so the server *skips* the first `offset` quads before
   collecting `limit`. This lets the user page through the file in windows
   (`offset=0`, `offset=200000`, `offset=400000`, …), making every region
   reachable without a full index. Reuses the existing streaming + caching
   pipeline (`~/.dsh/kgv-index-cache`, keyed by `source + format + offset +
   limit`) and needs only one more editor field plus a skip counter in
   `src/rdf-loader.js`.
2. **Full disk-backed index (proper whole-ontology exploration).** Parse the
   whole file once into a persisted, queryable index (triple store + ontology
   index) and serve arbitrary slices on demand — by class, predicate,
   namespace, offset, or SPARQL — so the entire dataset is explorable
   lazily. This is a larger build; the current `kgv-index-cache` caches only
   the bounded prefix, not a random-access index.

## Status

done
