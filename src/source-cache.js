/**
 * dsh-kgv — Host-side RDF source cache (pure, no DSH imports).
 *
 * The browser normally fetches RDF directly from CORS-enabled URLs. For
 * large-scale and non-CORS sources, the Host can fetch the document instead
 * (`/api/kgv-source/fetch`), caching the raw text to disk so repeat loads are
 * lazy and cheap. All functions are synchronous or use only `node:*` builtins
 * and injected dependencies, so they unit-test without DSH.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Default source-cache directory: `~/.dsh/kgv-source-cache`. */
export function defaultSourceCacheDir(env) {
  const home = env && typeof env.HOME === 'string' && env.HOME.trim() !== ''
    ? env.HOME.trim()
    : (typeof homedir === 'function' ? homedir() : '/tmp')
  return join(home, '.dsh', 'kgv-source-cache')
}

/** Default parsed-index cache directory: `~/.dsh/kgv-index-cache`. */
export function defaultIndexCacheDir(env) {
  const home = env && typeof env.HOME === 'string' && env.HOME.trim() !== ''
    ? env.HOME.trim()
    : (typeof homedir === 'function' ? homedir() : '/tmp')
  return join(home, '.dsh', 'kgv-index-cache')
}

/** A stable, path-safe cache key for a source URL. */
export function sourceCacheKey(url) {
  return createHash('sha1').update(String(url ?? '')).digest('hex')
}

/**
 * Fetch an http(s) RDF document, serving it from the on-disk cache when
 * present. `options.cacheDir` enables caching (best-effort: a cache read/write
 * failure never fails the fetch). `options.maxBytes` bounds the returned text.
 * Returns `{ text, cached }`.
 */
export async function fetchRdfSource(url, options = {}) {
  const s = String(url ?? '').trim()
  if (!/^https?:\/\//i.test(s)) throw new Error('RDF source must be an http(s) URL')

  const dir = typeof options.cacheDir === 'string' && options.cacheDir.trim() !== ''
    ? options.cacheDir.trim()
    : null
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : 128 * 1024 * 1024

  if (dir !== null) {
    const cachedPath = join(dir, `${sourceCacheKey(s)}.txt`)
    try {
      const existing = await readFile(cachedPath, 'utf8')
      return { text: existing, cached: true }
    } catch (error) {
      // cache miss — fall through to the network fetch
    }
  }

  const fetcher = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch
  if (typeof fetcher !== 'function') throw new Error('no fetch implementation available')
  const response = await fetcher(s)
  if (response === null || response === undefined || response.ok === false) {
    throw new Error(`RDF source fetch failed: HTTP ${response?.status ?? 'unknown'}`)
  }
  const text = await response.text()
  if (Buffer.byteLength(text) > maxBytes) throw new Error('RDF source is too large to load')

  if (dir !== null) {
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${sourceCacheKey(s)}.txt`), text)
    } catch (error) {
      // caching is best-effort; the fetched text still succeeds
    }
  }

  return { text, cached: false }
}
