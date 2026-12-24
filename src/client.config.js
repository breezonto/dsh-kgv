/**
 * dsh-kgv — `client.config.js` (package-local chunk).
 *
 * Normalizes a JSON configuration imported through Plaza's top-bar **Open**
 * button. A configuration carries graph metadata and the URL of the RDF
 * document to load. It may also be a configuration saved by Plaza's
 * "Save configuration" action, whose envelope wraps the provider's record in
 * `data`. This chunk is pure: no DOM, no dynamic `import()`, and no mutation
 * of the input.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  chunk: 'client.config.js',
  factory() {
    const URL_KEYS = ['url', 'rdfUrl', 'rdfURL', 'rdf_url', 'rdf', 'graphUrl', 'graph_url', 'sourceUrl', 'source_url']
    const FORMAT_KEYS = ['format', 'rdfFormat', 'rdf_format']
    const SERVER_LOAD_KEYS = ['serverLoad', 'server_load', 'loadOnServer', 'load_on_server']
    const SERVER_LIMIT_KEYS = ['serverLimit', 'server_limit', 'quadLimit', 'quad_limit', 'limit']
    const RESERVED_KEYS = new Set([
      ...URL_KEYS, ...FORMAT_KEYS, ...SERVER_LOAD_KEYS, ...SERVER_LIMIT_KEYS,
      'metadata', 'data', 'config', 'source',
      'inline', 'baseIRI', 'fileName', 'stats', 'entities', 'relations',
      'ontology', 'loadedAt', 'viewState', 'viewStateSource', 'nodeThumbnails',
      'nodeColors', 'edgeColors', 'thumbnailDir', 'demoThumbnailSeeded',
    ])

    function isObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function pickString(target, keys) {
      if (!isObject(target)) return null
      for (const key of keys) {
        const value = target[key]
        if (typeof value === 'string' && value.trim() !== '') return value.trim()
      }
      return null
    }

    function pickBoolean(target, keys) {
      if (!isObject(target)) return null
      for (const key of keys) {
        if (typeof target[key] === 'boolean') return target[key]
      }
      return null
    }

    function pickPositiveNumber(target, keys) {
      if (!isObject(target)) return null
      for (const key of keys) {
        const value = Number(target[key])
        if (Number.isFinite(value) && value > 0) return Math.trunc(value)
      }
      return null
    }

    function isAbsolutePath(value) {
      return value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(value)
    }

    function resolvePath(baseDir, relative) {
      const base = String(baseDir).replace(/\\/g, '/').replace(/\/+$/, '')
      const rel = String(relative).replace(/\\/g, '/')
      if (isAbsolutePath(rel)) return rel
      const parts = (base + '/' + rel).split('/')
      const out = []
      for (const part of parts) {
        if (part === '' || part === '.') continue
        if (part === '..') {
          if (out.length > 0) out.pop()
          continue
        }
        out.push(part)
      }
      return (base.startsWith('/') ? '/' : '') + out.join('/')
    }

    function metadataExtras(source) {
      if (!isObject(source)) return null
      const out = {}
      for (const [key, value] of Object.entries(source)) {
        if (RESERVED_KEYS.has(key)) continue
        out[key] = value
      }
      return Object.keys(out).length > 0 ? out : null
    }

    /**
     * Parse one imported configuration document.
     * @param unknown document parsed from JSON.
     * @param {{ baseDir?: string }} [options] - directory of the config file,
     *   used to resolve a relative RDF source path.
     * @returns {{ url: string, format: string, serverLoad: boolean, serverLimit: number | null, metadata: object | null, record: object | null }}
     * @throws when the document is not an object or carries no usable RDF URL.
     */
    function parseConfigDocument(document, options = {}) {
      if (!isObject(document)) throw new Error('Configuration must be a JSON object.')

      const wrapped = isObject(document.data) ? document.data
        : (isObject(document.config) ? document.config : null)
      const source = wrapped ?? document

      let metadata = isObject(source.metadata) ? source.metadata
        : (isObject(document.metadata) ? document.metadata : null)
      if (metadata === null) {
        // A direct configuration may keep its metadata at the top level. For a
        // saved Plaza envelope, collect the envelope's own metadata instead of
        // treating the provider's computed record fields as configuration.
        metadata = wrapped !== null ? metadataExtras({ ...document, data: undefined, config: undefined }) : metadataExtras(document)
      }

      let url = pickString(source, URL_KEYS)
        ?? pickString(metadata, URL_KEYS)
        ?? pickString(document, URL_KEYS)
      for (const key of ['source', 'rdf', 'graph']) {
        if (url !== null) break
        const nested = source[key]
        if (typeof nested === 'string') url = nested.trim() || null
        else if (isObject(nested)) url = pickString(nested, [...URL_KEYS, 'uri', 'href'])
      }
      const baseDir = isObject(options) && typeof options.baseDir === 'string' && options.baseDir.trim() !== ''
        ? options.baseDir.trim()
        : null
      if (url !== null && baseDir !== null && !/^https?:\/\//i.test(url) && !isAbsolutePath(url)) {
        url = resolvePath(baseDir, url)
      }
      if (url === null) throw new Error('Configuration must include an RDF URL.')

      const format = pickString(source, FORMAT_KEYS)
        ?? pickString(metadata, FORMAT_KEYS)
        ?? pickString(document, FORMAT_KEYS)
        ?? 'auto'
      const serverLoad = pickBoolean(source, SERVER_LOAD_KEYS)
        ?? pickBoolean(metadata, SERVER_LOAD_KEYS)
        ?? pickBoolean(document, SERVER_LOAD_KEYS)
        ?? false
      const serverLimit = pickPositiveNumber(source, SERVER_LIMIT_KEYS)
        ?? pickPositiveNumber(metadata, SERVER_LIMIT_KEYS)
        ?? pickPositiveNumber(document, SERVER_LIMIT_KEYS)

      // An http(s) document is fetched directly; a filesystem path is only
      // usable through the Host streaming loader, which the configuration
      // opts into with serverLoad.
      if (!/^https?:\/\//i.test(url) && !(serverLoad === true && url !== '')) {
        throw new Error('RDF URL must be an http(s) URL.')
      }

      return {
        url,
        format,
        serverLoad,
        serverLimit,
        metadata: metadata !== null && Object.keys(metadata).length > 0 ? metadata : null,
        record: isObject(document.data) ? document.data : null,
      }
    }

    return { parseConfigDocument }
  },
})
