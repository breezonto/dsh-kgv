/**
 * dsh-kgv — Host-side streaming RDF loader (pure, no DSH imports).
 *
 * Streams an RDF document (local filesystem path or http(s) URL) through a
 * format-appropriate streaming parser — never materializing the whole document
 * as a string — and builds the same compact `KnowledgeGraph` model the browser
 * half consumes. A `limit` bounds how many quads are ingested into memory (so an
 * 800 MB ontology can be loaded *partially*), and the bounded result is cached
 * to disk so repeat loads are instant.
 *
 * The parser modules (`n3`, `rdfxml-streaming-parser`) are injected via loaders
 * so the module itself stays testable without DSH and without forcing the Host
 * entry to eagerly import them.
 */

import { createReadStream } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// ---------------------------------------------------------------------------
// Label helpers (kept in sync with client.rdf.js so host + client labels match)
// ---------------------------------------------------------------------------
const PREFIXES = [
  ['foaf', 'http://xmlns.com/foaf/0.1/'],
  ['rdf', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'],
  ['rdfs', 'http://www.w3.org/2000/01/rdf-schema#'],
  ['owl', 'http://www.w3.org/2002/07/owl#'],
  ['xsd', 'http://www.w3.org/2001/XMLSchema#'],
  ['dc', 'http://purl.org/dc/elements/1.1/'],
  ['dct', 'http://purl.org/dc/terms/'],
  ['schema', 'http://schema.org/'],
  ['vcard', 'http://www.w3.org/2006/vcard/ns#'],
  ['geo', 'http://www.w3.org/2003/01/geo/wgs84_pos#'],
  ['skos', 'http://www.w3.org/2004/02/skos/core#'],
  ['sh', 'http://www.w3.org/ns/shacl#'],
  ['obo', 'http://purl.obolibrary.org/obo/'],
  ['oboInOwl', 'http://www.geneontology.org/formats/oboInOwl#'],
]
const PREFIX_ENTRIES = PREFIXES.map(([prefix, ns]) => ({ prefix, ns })).sort((a, b) => b.ns.length - a.ns.length)

function truncate(text, max) {
  const s = String(text ?? '')
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

function prettify(iri) {
  if (typeof iri !== 'string' || iri === '') return '(blank)'
  for (const entry of PREFIX_ENTRIES) {
    if (iri === entry.ns) return `${entry.prefix}:`
    if (iri.startsWith(entry.ns)) return `${entry.prefix}:${iri.slice(entry.ns.length)}`
  }
  const hash = iri.lastIndexOf('#')
  const slash = iri.lastIndexOf('/')
  const cut = Math.max(hash, slash)
  if (cut >= 0 && cut < iri.length - 1) return iri.slice(cut + 1)
  if (cut === iri.length - 1) {
    const prev = iri.lastIndexOf('/', cut - 1)
    return prev >= 0 ? iri.slice(prev + 1, cut) : iri
  }
  return iri
}

function namespaceOf(iri) {
  if (typeof iri !== 'string' || iri === '') return ''
  const hash = iri.lastIndexOf('#')
  const slash = iri.lastIndexOf('/')
  const cut = Math.max(hash, slash)
  return cut < 0 ? '' : iri.slice(0, cut + 1)
}

function termId(term) {
  if (term.termType === 'BlankNode') return `_:${term.value}`
  if (term.termType === 'NamedNode') return term.value
  if (term.termType === 'Literal') return `literal:${term.value}`
  return String(term.value ?? 'term')
}

// ---------------------------------------------------------------------------
// KnowledgeGraph model (mirrors client.rdf.js `buildKnowledgeGraph`)
// ---------------------------------------------------------------------------
export function buildKnowledgeGraph(quads) {
  const nodeMap = new Map()
  const edges = []
  const relationCounts = new Map()
  const compactQuads = []
  const namedGraphs = new Set()
  const namespaces = new Set()
  let literalCount = 0

  function ensureNode(term) {
    const id = termId(term)
    if (nodeMap.has(id)) return nodeMap.get(id)
    const node = {
      id,
      kind: term.termType === 'BlankNode' ? 'blank' : 'resource',
      value: term.value,
      label: term.termType === 'BlankNode' ? `_:${truncate(term.value, 24)}` : prettify(term.value),
      props: [],
    }
    nodeMap.set(id, node)
    return node
  }

  function recordNamespace(term) {
    if (term && term.termType === 'NamedNode') {
      const ns = namespaceOf(term.value)
      if (ns !== '') namespaces.add(ns)
    }
  }

  for (const quad of quads ?? []) {
    if (quad === null || quad === undefined) continue
    const { subject, predicate, object } = quad
    const graphId = quad.graph && quad.graph.termType === 'NamedNode' ? quad.graph.value : null
    if (graphId !== null) namedGraphs.add(graphId)
    const predLabel = prettify(predicate && predicate.value)
    const predId = predicate && predicate.termType === 'NamedNode' ? predicate.value : termId(predicate)
    relationCounts.set(predLabel, (relationCounts.get(predLabel) || 0) + 1)

    compactQuads.push({
      s: termId(subject),
      p: predId,
      o: object && object.termType === 'Literal' ? String(object.value ?? '') : termId(object),
      g: graphId,
      literal: object && object.termType === 'Literal',
    })

    recordNamespace(subject)
    recordNamespace(predicate)
    recordNamespace(object)

    if (object && object.termType === 'Literal') {
      literalCount += 1
      const subjectNode = ensureNode(subject)
      subjectNode.props.push({ label: predLabel, value: truncate(object.value, 72) })
      continue
    }

    const source = ensureNode(subject)
    const target = ensureNode(object)
    edges.push({ id: `e${edges.length}`, source: source.id, target: target.id, label: predLabel, predicate: predId, graph: graphId })
  }

  const nodes = [...nodeMap.values()]
  const entities = [...new Set(nodes.filter((n) => n.kind === 'resource').map((n) => n.label))].filter(Boolean)
  const relations = [...relationCounts.keys()]
  const stats = { nodeCount: nodes.length, edgeCount: edges.length, literalCount, namedGraphCount: namedGraphs.size }
  // `namedGraphs` / `namespaces` are returned as sorted ARRAYS (not Sets): this
  // host-side model is serialized to JSON for the browser, and JSON.stringify
  // turns a Set into `{}` (which is not iterable client-side).
  return { nodes, edges, stats, entities: entities.slice(0, 200), relations, quads: compactQuads, namedGraphs: [...namedGraphs].sort(), namespaces: [...namespaces].sort() }
}

// ---------------------------------------------------------------------------
// Format detection
// ---------------------------------------------------------------------------
export function detectRdfFormat(source, requested) {
  const s = String(source ?? '')
  if (requested === 'application/rdf+xml') return 'application/rdf+xml'
  if (requested === 'application/n-triples') return 'application/n-triples'
  if (requested === 'application/trig') return 'application/trig'
  if (requested === 'text/turtle' || requested === 'text/n3') return 'text/turtle'
  if (/\.(owl|rdf|rdfxml|xml)$/i.test(s)) return 'application/rdf+xml'
  if (/\.(nt)$/i.test(s)) return 'application/n-triples'
  if (/\.(trig)$/i.test(s)) return 'application/trig'
  return 'text/turtle'
}

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------
async function defaultLoadN3() { return import('n3') }
async function defaultLoadRdfXml() { return import('rdfxml-streaming-parser') }

function collectQuads(readable, parser, limit, onProgress) {
  return new Promise((resolve, reject) => {
    const quads = []
    let settled = false
    let truncated = false
    const settle = (err) => {
      if (settled) return
      settled = true
      try { readable.destroy() } catch { /* noop */ }
      try { parser.destroy() } catch { /* noop */ }
      if (err) reject(err)
      else resolve({ quads, truncated })
    }
    parser.on('data', (quad) => {
      if (quads.length < limit) {
        quads.push(quad)
        if (typeof onProgress === 'function') onProgress(quads.length)
      }
      if (quads.length >= limit) { truncated = true; settle() }
    })
    parser.on('end', () => settle())
    parser.on('error', (err) => settle(err))
    readable.on('error', (err) => settle(err))
    readable.pipe(parser)
  })
}

async function createParser(format, baseIRI, options) {
  if (format === 'application/rdf+xml') {
    const load = options.loadRdfXml || defaultLoadRdfXml
    let mod
    try { mod = await load() } catch (error) {
      throw new Error('RDF/XML streaming parser is not installed (rdfxml-streaming-parser). Reinstall the dsh-kgv bundle to fetch its runtime dependencies.')
    }
    const RdfXmlParser = (mod && (mod.RdfXmlParser || (mod.default && mod.default.RdfXmlParser))) || null
    if (typeof RdfXmlParser !== 'function') throw new Error('RDF/XML streaming parser is unavailable')
    return new RdfXmlParser({ baseIRI, trackPosition: false })
  }
  const load = options.loadN3 || defaultLoadN3
  let mod
  try { mod = await load() } catch (error) {
    throw new Error('N3 streaming parser is not installed (n3). Reinstall the dsh-kgv bundle to fetch its runtime dependencies.')
  }
  const StreamParser = (mod && (mod.StreamParser || (mod.default && mod.default.StreamParser))) || null
  if (typeof StreamParser !== 'function') throw new Error('N3 streaming parser is unavailable')
  return new StreamParser({ format, baseIRI })
}

/**
 * Stream an RDF document and build a bounded `KnowledgeGraph`.
 * @param {object} options
 *   path/url  — exactly one of a local filesystem path or http(s) URL;
 *   format    — 'auto' | 'application/rdf+xml' | 'text/turtle' | …;
 *   limit     — max quads to ingest (default 200000); the load stops early and
 *               reports `truncated` once reached, so huge files load partially;
 *   cacheDir  — optional directory; the bounded result is cached as JSON there;
 *   loadN3 / loadRdfXml / fetchImpl / onProgress — injectable seams.
 * @returns {Promise<{ kg, count, truncated, cached }>}
 */
export async function streamRdf(options = {}) {
  const path = typeof options.path === 'string' && options.path.trim() !== '' ? options.path.trim() : null
  const url = typeof options.url === 'string' && options.url.trim() !== '' ? options.url.trim() : null
  if (path === null && url === null) throw new Error('streamRdf: a path or url is required')

  const source = path ?? url
  const format = detectRdfFormat(source, options.format)
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : 200000
  const baseIRI = typeof options.baseIRI === 'string' && options.baseIRI !== '' ? options.baseIRI : (path !== null ? `file://${path}` : url)
  const cacheDir = typeof options.cacheDir === 'string' && options.cacheDir.trim() !== '' ? options.cacheDir.trim() : null
  const cacheKey = createHash('sha1').update(`v2\u0000${source}\u0000${format}\u0000${limit}`).digest('hex')

  if (cacheDir !== null) {
    const cachedPath = join(cacheDir, `${cacheKey}.json`)
    try {
      const raw = JSON.parse(await readFile(cachedPath, 'utf8'))
      return { kg: raw.kg, count: raw.count ?? 0, truncated: raw.truncated === true, cached: true }
    } catch { /* cache miss */ }
  }

  let readable
  if (path !== null) {
    readable = createReadStream(path)
  } else {
    const fetcher = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch
    if (typeof fetcher !== 'function') throw new Error('no fetch implementation available')
    const response = await fetcher(url)
    if (response === null || response === undefined || response.ok === false) {
      throw new Error(`RDF source fetch failed: HTTP ${response?.status ?? 'unknown'}`)
    }
    if (typeof response.body === 'undefined' || response.body === null) throw new Error('RDF source returned no stream')
    readable = Readable.fromWeb(response.body)
  }

  const parser = await createParser(format, baseIRI, options)
  const { quads, truncated } = await collectQuads(readable, parser, limit, options.onProgress)
  const kg = buildKnowledgeGraph(quads)
  const result = { kg, count: quads.length, truncated, cached: false }

  if (cacheDir !== null) {
    try {
      await mkdir(cacheDir, { recursive: true })
      await writeFile(join(cacheDir, `${cacheKey}.json`), JSON.stringify(result))
    } catch { /* caching is best-effort */ }
  }

  return result
}
