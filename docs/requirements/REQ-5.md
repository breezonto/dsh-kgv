# REQ-5 — Agentic thumbnail search + automatic caching directory

## Summary

Give the Agent a complete, zero-configuration pipeline for attaching a node
thumbnail: search for an image, download and cache it into a directory the
plugin creates automatically, feed it back for rendering, and keep the used
directory visible in the editor. The directory defaults to `~/.dsh/thumbnails`
so neither the user nor the Agent has to specify one.

## Motivation

User feedback:

1. There should be an interface for the Agent to automatically search for
   thumbnail images.
2. The Agent should be able to make a directory, download/cache the image, and
   feed it to the plugin for rendering.
3. The directory the Agent uses should automatically appear in the editor's
   "Thumbnails directory" field.
4. The directory should default to `/home/<current_user>/.dsh/thumbnails`, so
   the user never has to type it.

## Acceptance criteria

- **Agentic search interface.** The Agent web-searches for an appropriate image
  and attaches it through the `kgv_set_node_thumbnail` tool; the tool
  description documents the search → attach → cache → render flow. ✅
- **Automatic directory + cache.** Both the tool and the manual upload route
  create the target directory (`mkdir -p`) and write the downloaded image into
  it; rendering reads from that cached file (same-origin `/api/kgv-thumbnails/file`). ✅
- **Path reflects in the field.** The tool persists the directory it actually
  used into the record (`thumbnailDir`), so it appears in the editor's
  "Thumbnails directory" input; the manual upload flow persists the directory
  the host resolved too. ✅
- **Sensible default.** `defaultThumbnailDir(env)` resolves to
  `~/.dsh/thumbnails` (via `env.HOME` / `os.homedir()`), used whenever no
  directory is configured. A `GET /api/kgv-thumbnails/default-dir` endpoint and
  the editor placeholder surface this default. ✅
- **Regression-safe.** Tests updated (44/44 passing), including default-directory
  resolution and directory persistence. ✅

## Design notes / constraints

- The Agent searches with its own `web_search` capability; the host has no image
  search backend, so the search step is external and the tool receives a
  concrete image URL (http(s) or `data:`).
- `defaultThumbnailDir` switched from `$DSH_HOME/storages/kgv-thumbnails` to
  `<home>/.dsh/thumbnails` per the requirement; `env.HOME` remains the test
  seam and `os.homedir()` is the fallback.
- The POST `/api/kgv-thumbnails/thumbnail` route accepts an empty `dir` and
  resolves the default on the host, returning `{ url, dir }`; the client then
  writes `dir` back into the record so the field stays in sync.
- `kgvSetNodeThumbnail` now sets `record.thumbnailDir = dir` before
  `putTabRecord`, and returns `dir` in its result (the tool output schema was
  extended with a `dir` field).
- The Tim Berners-Lee demo thumbnail is no longer hard-coded in the client: on
  first load it is seeded through the same cache-and-persist flow, guarded by a
  `demoThumbnailSeeded` flag so it seeds exactly once and can then be removed or
  replaced like any other thumbnail.

## Status

done
