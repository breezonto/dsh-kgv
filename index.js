/**
 * dsh-kgv — Host half.
 *
 * 1. Registers a data provider with dsh-plaza (the `transform → corpora`
 *    contract).
 * 2. Adds node thumbnails: an image (avatar/profile/art) per node, persisted in
 *    the Plaza record, cached to a directory on disk, and renderable in the
 *    graph. Pure helpers live in `src/thumbnail-helpers.js` (unit-tested).
 * 3. Registers the `kgv_set_node_thumbnail` tool so an Agent can search for and
 *    attach an image to a node.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  cacheThumbnailFile,
  contentTypeForFilename,
  defaultThumbnailDir,
  kgvSetNodeThumbnail,
  sanitizeThumbnailFilename,
  thumbnailCacheName,
  thumbnailFileUrl,
} from './src/thumbnail-helpers.js'
import {
  defaultSourceCacheDir,
  defaultIndexCacheDir,
  fetchRdfSource,
} from './src/source-cache.js'
import { streamRdf } from './src/rdf-loader.js'

export const inject = ['plaza', 'tools', 'webServer']

function asList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.length > 0) : []
}

/** The abstract transform contract: a graph summary becomes corpora text. */
export function kgvTransform(record) {
  const data = record ?? {}
  const hasInline = typeof data.inline === 'string' && data.inline.length > 0
  const url = typeof data.url === 'string' && data.url.length > 0 ? data.url : (hasInline ? '(in-memory RDF)' : '(no RDF source)')
  const stats = data.stats ?? {}
  const entities = asList(data.entities)
  const relations = asList(data.relations)
  const edgeCount = typeof stats.edgeCount === 'number' ? stats.edgeCount : 0
  const literalCount = typeof stats.literalCount === 'number' ? stats.literalCount : 0

  const ontology = data.ontology ?? {}
  const oStats = ontology.stats ?? {}
  const classes = Array.isArray(ontology.classes) ? ontology.classes : []
  const thumbnailCount = data.nodeThumbnails !== null && typeof data.nodeThumbnails === 'object'
    ? Object.keys(data.nodeThumbnails).length
    : 0
  const activeSlice = data.viewState !== null && typeof data.viewState === 'object' ? data.viewState.slice : null

  const lines = [
    `Knowledge graph from ${url}: ${entities.length} entities, ${edgeCount} edges${literalCount > 0 ? `, ${literalCount} literal values` : ''}${thumbnailCount > 0 ? `, ${thumbnailCount} node thumbnails` : ''}.`,
  ]
  if (typeof oStats.classCount === 'number' && oStats.classCount > 0) {
    lines.push(`Ontology: ${oStats.classCount} classes, ${oStats.instanceCount ?? 0} instances, ${oStats.propertyCount ?? 0} properties.`)
  }
  if (activeSlice !== null && typeof activeSlice === 'object' && typeof activeSlice.strategy === 'string') {
    lines.push(`Active slice: ${activeSlice.strategy}.`)
  }
  if (entities.length > 0) lines.push(`Entities: ${entities.join(', ')}`)
  if (relations.length > 0) lines.push(`Relations: ${relations.join(', ')}`)
  if (classes.length > 0) {
    lines.push(`Classes: ${classes.map((c) => `${c.label ?? c.id} (${c.memberCount ?? 0} instances)`).join(', ')}`)
  }
  return lines.join('\n')
}

function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 8 * 1024 * 1024) { reject(new Error('request body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function apply(ctx) {
  // Register each resource in its own ctx.effect immediately, so a later throw
  // still cleans up earlier registrations when the fiber is disposed.
  const providerDispose = ctx.plaza.registerProvider({
    id: 'kgv',
    label: 'Knowledge Graph',
    description: 'Load and explore RDF knowledge graphs (Turtle, N3, N-Triples, RDF/XML) with ontology-driven summarization, semantic levels of detail, node thumbnails, and a swappable graph engine.',
    transform: kgvTransform,
  })
  ctx.effect(() => providerDispose, 'kgv: plaza provider')

  const routeDispose = ctx.webServer.register({
    kind: 'prefix',
    path: '/api/kgv-thumbnails',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://x')
        const method = (req.method ?? 'GET').toUpperCase()

        if (method === 'POST' && url.pathname === '/api/kgv-thumbnails/thumbnail') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const requestedDir = String(body.dir ?? '').trim()
          // Empty directory falls back to the default (~/.dsh/thumbnails), so
          // neither the user nor the agent has to specify one.
          const dir = requestedDir !== '' ? requestedDir : defaultThumbnailDir(process.env)
          const nodeId = String(body.nodeId ?? body.filename ?? 'node')
          const name = thumbnailCacheName(nodeId, body.dataUrl)
          await cacheThumbnailFile(dir, sanitizeThumbnailFilename(nodeId), body.dataUrl)
          json(res, 200, { ok: true, url: thumbnailFileUrl(dir, name), dir })
          return
        }

        if (method === 'GET' && url.pathname === '/api/kgv-thumbnails/default-dir') {
          json(res, 200, { dir: defaultThumbnailDir(process.env) })
          return
        }

        if (method === 'GET' && url.pathname === '/api/kgv-thumbnails/file') {
          const dir = String(url.searchParams.get('dir') ?? '').trim()
          const name = String(url.searchParams.get('name') ?? '')
          if (dir === '' || !/^[a-zA-Z0-9._-]+$/.test(name)) {
            json(res, 400, { error: 'invalid thumbnail request' })
            return
          }
          let body
          try {
            body = await readFile(join(dir, name))
          } catch (error) {
            if (error && error.code === 'ENOENT') { json(res, 404, { error: 'thumbnail not found' }); return }
            throw error
          }
          res.writeHead(200, {
            'content-type': contentTypeForFilename(name),
            'cache-control': 'no-store',
            'content-length': body.length,
          })
          res.end(body)
          return
        }

        json(res, 404, { error: 'unknown route' })
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  })
  ctx.effect(() => routeDispose, 'kgv: thumbnail route')

  // Server-side RDF source fetch + cache: the browser can load large or
  // non-CORS documents through this proxy, with the raw text cached to disk so
  // repeat loads are lazy (see `fetchRdfSource` in src/source-cache.js).
  const sourceRouteDispose = ctx.webServer.register({
    kind: 'prefix',
    path: '/api/kgv-source',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://x')
        const method = (req.method ?? 'GET').toUpperCase()

        if (method === 'POST' && url.pathname === '/api/kgv-source/fetch') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const source = String(body.url ?? '').trim()
          if (source === '') { json(res, 400, { error: 'url is required' }); return }
          const dir = String(body.cacheDir ?? '').trim() !== '' ? String(body.cacheDir).trim() : defaultSourceCacheDir(process.env)
          const result = await fetchRdfSource(source, { cacheDir: dir })
          json(res, 200, { ok: true, text: result.text, cached: result.cached, cacheDir: dir })
          return
        }

        // Streaming parse: accepts a local filesystem path or http(s) URL,
        // streams it through the format-appropriate parser (never holding the
        // whole document in memory), bounds ingestion with `limit`, and returns
        // the parsed graph. Cached to ~/.dsh/kgv-index-cache.
        if (method === 'POST' && url.pathname === '/api/kgv-source/parse') {
          const body = JSON.parse((await readBody(req)) || '{}')
          const path = String(body.path ?? '').trim()
          const sourceUrl = String(body.url ?? '').trim()
          if (path === '' && sourceUrl === '') { json(res, 400, { error: 'path or url is required' }); return }
          const format = String(body.format ?? 'auto')
          const limit = Number.isFinite(body.limit) && body.limit > 0 ? body.limit : 200000
          const result = await streamRdf({
            path: path !== '' ? path : null,
            url: sourceUrl !== '' ? sourceUrl : null,
            format,
            limit,
            cacheDir: defaultIndexCacheDir(process.env),
          })
          json(res, 200, { ok: true, kg: result.kg, count: result.count, truncated: result.truncated, cached: result.cached })
          return
        }

        if (method === 'GET' && url.pathname === '/api/kgv-source/default-dir') {
          json(res, 200, { dir: defaultSourceCacheDir(process.env) })
          return
        }

        json(res, 404, { error: 'unknown route' })
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  })
  ctx.effect(() => sourceRouteDispose, 'kgv: source route')

  const toolDispose = ctx.tools.register(defineTool({
    name: 'kgv_set_node_thumbnail',
    description: 'Set the thumbnail image of a node in the Knowledge Graph view. To attach an image automatically: (1) search the web for an appropriate image (avatar, portrait, logo, or cover art) matching the node\'s label, then (2) call this tool with the chosen image URL (http(s) or data:). The image is downloaded and cached into the thumbnail directory, which is created automatically and defaults to ~/.dsh/thumbnails. The directory actually used is saved back to the Knowledge Graph tab\'s "Thumbnails directory" field, and the cached image then renders on the node in the graph.',
    parameters: {
      nodeId: { type: 'string', required: true, description: 'The node id (an IRI or blank-node id) to attach the thumbnail to.' },
      imageUrl: { type: 'string', required: true, description: 'An http(s) image URL or a data: URL to use as the thumbnail.' },
      offsetX: { type: 'number', description: 'Horizontal offset in pixels of the thumbnail relative to the node circle; defaults to 0.' },
      offsetY: { type: 'number', description: 'Vertical offset in pixels of the thumbnail relative to the node circle; defaults to 0.' },
      thumbnailDir: { type: 'string', description: 'Optional directory to cache the image file in. Defaults to the Knowledge Graph tab\'s configured thumbnail directory, or ~/.dsh/thumbnails if none is set. The directory used is saved back to the tab so it shows in the Thumbnails directory field.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          nodeId: { type: 'string' },
          src: { type: 'string' },
          cachedPath: { type: 'string' },
          dir: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args) {
      return kgvSetNodeThumbnail(ctx, args)
    },
  }))
  ctx.effect(() => toolDispose, 'kgv: thumbnail tool')
}
