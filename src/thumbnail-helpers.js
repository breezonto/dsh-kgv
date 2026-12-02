/**
 * dsh-kgv — Host-side thumbnail helpers (pure, no DSH imports).
 *
 * Kept separate from `index.js` so the logic is unit-testable in Node without
 * resolving `@deepseek-ai/dsh-tools`. All functions are synchronous or use only
 * `node:*` builtins and injected dependencies.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A safe file-name stem for a node id (an IRI or blank-node id). */
export function sanitizeThumbnailFilename(nodeId) {
  const base = String(nodeId ?? 'node').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120)
  return base || 'node'
}

/** Clamp a thumbnail offset (px, relative to the node's visible circle). */
export function normalizeThumbnailOffset(value) {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? Math.max(-500, Math.min(500, n)) : 0
}

/**
 * Default thumbnail cache directory: `~/.dsh/thumbnails` (the current user's
 * home directory). `env.HOME` is honored when present (tests set it
 * explicitly); `os.homedir()` is the fallback so the directory resolves even
 * when HOME is unset. Users never have to type a directory for it to work.
 */
export function defaultThumbnailDir(env) {
  const home = env && typeof env.HOME === 'string' && env.HOME.trim() !== ''
    ? env.HOME.trim()
    : (typeof homedir === 'function' ? homedir() : '/tmp')
  return join(home, '.dsh', 'thumbnails')
}

/** Decode a `data:image/<type>;base64,<…>` URL to `{ ext, buffer }`, or null. */
export function decodeDataUrl(dataUrl) {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? '').trim())
  if (match === null) return null
  const mime = match[1]
  const ext = (mime.split('/')[1] || 'png').split('+')[0].toLowerCase()
  const buffer = Buffer.from(match[2], 'base64')
  return { ext, buffer }
}

/** Write a base64 data URL to `dir/<filename>.<ext>`, creating the directory. */
export async function cacheThumbnailFile(dir, filename, dataUrl) {
  const decoded = decodeDataUrl(dataUrl)
  if (decoded === null) throw new Error('thumbnail is not a base64 data URL')
  const target = String(dir || '').trim()
  if (target === '') throw new Error('thumbnail directory is empty')
  await mkdir(target, { recursive: true })
  const fullPath = join(target, `${filename}.${decoded.ext}`)
  await writeFile(fullPath, decoded.buffer)
  return fullPath
}

/** The cached file name for a node's thumbnail, including its extension. */
export function thumbnailCacheName(nodeId, dataUrl) {
  const ext = decodeDataUrl(dataUrl)?.ext ?? 'png'
  return `${sanitizeThumbnailFilename(nodeId)}.${ext}`
}

/** The servable (same-origin) URL of a cached thumbnail file. */
export function thumbnailFileUrl(dir, name) {
  return `/api/kgv-thumbnails/file?dir=${encodeURIComponent(String(dir ?? ''))}&name=${encodeURIComponent(String(name ?? ''))}`
}

/** Map a cached file name to an image content type. */
export function contentTypeForFilename(filename) {
  const ext = String(filename ?? '').split('.').pop().toLowerCase()
  switch (ext) {
    case 'png': return 'image/png'
    case 'jpg': case 'jpeg': return 'image/jpeg'
    case 'gif': return 'image/gif'
    case 'webp': return 'image/webp'
    case 'svg': return 'image/svg+xml'
    default: return 'application/octet-stream'
  }
}

/**
 * Resolve an image source to a data URL: data URLs pass through; http(s) URLs
 * are fetched (optionally via `fetchImpl`) and re-encoded as a data URL so the
 * browser can draw them cross-origin.
 */
export async function resolveThumbnailDataUrl(source, fetchImpl) {
  const s = String(source ?? '').trim()
  if (s === '') throw new Error('thumbnail source is empty')
  if (s.startsWith('data:')) return s
  if (/^https?:\/\//i.test(s)) {
    const fetcher = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
    if (typeof fetcher !== 'function') throw new Error('no fetch implementation available')
    const response = await fetcher(s)
    if (!response || response.ok === false) throw new Error(`thumbnail fetch failed: HTTP ${response?.status ?? 'unknown'}`)
    const arrayBuffer = await response.arrayBuffer()
    const mime = (response.headers && response.headers.get && response.headers.get('content-type')) || 'image/png'
    return `data:${mime};base64,${Buffer.from(arrayBuffer).toString('base64')}`
  }
  throw new Error('thumbnail must be an http(s) URL or a data URL')
}

/** Immutably merge a node thumbnail into a Plaza record. */
export function applyThumbnailToRecord(record, nodeId, src, offsetX, offsetY) {
  const next = { ...(record ?? {}) }
  const nodeThumbnails = { ...(next.nodeThumbnails ?? {}) }
  nodeThumbnails[nodeId] = {
    src: String(src ?? ''),
    offsetX: normalizeThumbnailOffset(offsetX),
    offsetY: normalizeThumbnailOffset(offsetY),
  }
  next.nodeThumbnails = nodeThumbnails
  return next
}

/**
 * Core tool logic: resolve the image, cache it to the thumbnail directory, and
 * persist it into the current Knowledge Graph tab's Plaza record.
 * `ctx` needs `{ plaza }` (the Plaza service); it is injectable for tests.
 */
export async function kgvSetNodeThumbnail(ctx, args, env = process.env) {
  const nodeId = String(args?.nodeId ?? '').trim()
  if (nodeId === '') throw new Error('nodeId is required')

  const dataUrl = await resolveThumbnailDataUrl(args.imageUrl)

  const state = await ctx.plaza.getState()
  const tab = (Array.isArray(state?.tabs) ? state.tabs : []).find((t) => t && t.providerId === 'kgv')
  if (tab === undefined) throw new Error('no Knowledge Graph tab is open in Plaza')

  const record = (await ctx.plaza.getTabRecord(tab.id)) ?? {}
  const dir = (typeof args.thumbnailDir === 'string' && args.thumbnailDir.trim() !== '')
    ? args.thumbnailDir.trim()
    : (typeof record.thumbnailDir === 'string' && record.thumbnailDir.trim() !== '')
      ? record.thumbnailDir.trim()
      : defaultThumbnailDir(env)

  let src = dataUrl
  let cachedPath = null
  try {
    cachedPath = await cacheThumbnailFile(dir, sanitizeThumbnailFilename(nodeId), dataUrl)
    // Render from the cache so the image file (not the inline data URL) is the
    // source of truth; fall back to the data URL when caching fails.
    src = thumbnailFileUrl(dir, thumbnailCacheName(nodeId, dataUrl))
  } catch (error) {
    // Caching is best-effort: keep the data URL in the record.
    cachedPath = null
  }

  const next = applyThumbnailToRecord(record, nodeId, src, args.offsetX, args.offsetY)
  // Persist the directory that was actually used so it is reflected in the
  // editor's "Thumbnails directory" field (agent-specified or default path).
  next.thumbnailDir = dir
  await ctx.plaza.putTabRecord(tab.id, next)

  const result = { ok: true, nodeId, src, dir }
  if (cachedPath !== null) result.cachedPath = cachedPath
  return result
}
