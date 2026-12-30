/**
 * dsh-kgv — browser half (entry module).
 *
 * Adds a "Knowledge Graph" data view to Plaza (dsh-plaza), the same way
 * dsh-babylon does: `plazaClient.register({ id, label, canvas, editor })`.
 *
 * This entry is thin orchestration + presentation. The domain logic is split
 * into package-local chunks loaded on demand through `require.async`:
 *
 *   client.config.js   — imported JSON configuration normalization
 *   client.rdf.js      — RDF parsing + raw KnowledgeGraph build (layer 1)
 *   client.ontology.js — ontology extraction / classification / hierarchy (layer 2)
 *   client.semantic.js — summarization + semantic LOD view selection (layer 3)
 *   client.engine.js   — sigma.js renderer behind the engine seam (layer 4)
 *
 * A per-tab store holds `{ status, kg, ontology, viewState }` and a shared
 * domain cache dedupes fetches/parses across tabs. The React views talk only
 * to the store + the domain/engine seams — never to sigma.js or N3.js directly.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  factory(require) {
    const React = require('react')
    // react-dom is a shared platform module (used for portals); the explorer
    // dialog portals to <body> so it sits above Plaza's stacked overlays.
    const ReactDOM = require('react-dom')
    const h = React.createElement

    // ---------------------------------------------------------------------
    // CDN dependencies (browser-only; injected into the pure chunks)
    // ---------------------------------------------------------------------
    const SIGMA_URL = 'https://cdn.jsdelivr.net/npm/sigma@3.0.0/+esm'
    // sigma's `rendering` subpath exposes the edge-program factories (e.g.
    // `createEdgeArrowProgram`) that the main `+esm` bundle does not re-export.
    // This file and its relative imports are all pre-bundled ESM chunks with
    // `access-control-allow-origin: *`, so it is safe to import in the browser.
    const SIGMA_RENDERING_URL = 'https://cdn.jsdelivr.net/npm/sigma@3.0.0/rendering/dist/sigma-rendering.esm.js'
    const GRAPHOLOGY_URL = 'https://cdn.jsdelivr.net/npm/graphology@0.25.4/+esm'
    const FORCE_ATLAS2_URL = 'https://cdn.jsdelivr.net/npm/graphology-layout-forceatlas2@0.10.1/+esm'
    const EXPORT_IMAGE_URL = 'https://cdn.jsdelivr.net/npm/@sigma/export-image@3.0.0/+esm'
    // Mirrors DEFAULT_RDF_URL in client.rdf.js (kept here so the editor can
    // fall back before the rdf chunk loads).
    const DEFAULT_RDF_URL = 'https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3'
    // Client Remote namespace used to read an imported configuration file.
    // Bound in `apply`, after this bundle's injections are available.
    let remote = null

    // Demo thumbnail for the built-in FOAF card (Tim Berners-Lee). It is no
    // longer hard-coded as an always-on overlay: on first load it is downloaded,
    // cached into the thumbnail directory, and persisted as a normal record
    // entry (see `seedDemoThumbnail`), so the user can remove or replace it like
    // any other thumbnail.
    const DEMO_THUMBNAIL = {
      nodeId: 'https://www.w3.org/People/Berners-Lee/card#i',
      src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4e/Sir_Tim_Berners-Lee_(cropped).jpg/330px-Sir_Tim_Berners-Lee_(cropped).jpg',
    }

    const MAX_RENDER_NODES = 500
    const DEFAULT_HOPS = 2
    const MAX_HOPS = 6
    // Server-side streaming: how many quads to ingest from a source by default.
    // This is a *soft* prefix bound (not a file-size cap) — the file is streamed
    // in chunks and never fully materialized, and the value is user-adjustable.
    const DEFAULT_SERVER_LIMIT = 200000
    const MAX_SERVER_LIMIT = 5000000

    // Default node-fill colors (keep in sync with DEFAULT_NODE_COLORS in
    // src/client.engine.js). The user can override these in the editor's
    // "Node colors" palette and they persist in the Plaza record.
    const DEFAULT_NODE_COLORS = {
      class: '#4ade80',
      resource: '#a855f7',
      blank: '#f59e0b',
      ghost: '#94a3b8',
      cluster: '#38bdf8',
    }

    function mergeNodeColors(override) {
      const out = { ...DEFAULT_NODE_COLORS }
      if (override !== null && typeof override === 'object') {
        for (const key of Object.keys(DEFAULT_NODE_COLORS)) {
          const value = override[key]
          if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) out[key] = value
        }
      }
      return out
    }

    // Default link (edge) colors (keep in sync with DEFAULT_EDGE_COLORS in
    // src/client.engine.js). Overridable via the editor's palette widget.
    const DEFAULT_EDGE_COLORS = {
      edge: '#b9c4d6',
      aggregate: '#7cc4ff',
      hierarchy: '#a5b4cc',
      typeEdge: '#8b9bb4',
      axiom: '#fbbf24',
      shape: '#34d399',
    }

    function mergeEdgeColors(override) {
      const out = { ...DEFAULT_EDGE_COLORS }
      if (override !== null && typeof override === 'object') {
        for (const key of Object.keys(DEFAULT_EDGE_COLORS)) {
          const value = override[key]
          if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) out[key] = value
        }
      }
      return out
    }

    /** Validate a persisted `nodeThumbnails` map into `{ [nodeId]: { src, offsetX, offsetY } }`. */
    function normalizeThumbnails(map) {
      if (map === null || typeof map !== 'object') return {}
      const out = {}
      for (const [id, thumb] of Object.entries(map)) {
        if (thumb === null || typeof thumb !== 'object') continue
        const src = typeof thumb.src === 'string' ? thumb.src : ''
        if (src === '') continue
        out[id] = {
          src,
          offsetX: Number.isFinite(thumb.offsetX) ? thumb.offsetX : 0,
          offsetY: Number.isFinite(thumb.offsetY) ? thumb.offsetY : 0,
        }
      }
      return out
    }

    /** Read a local File as a data URL. */
    function readLocalImage(file) {
      return new Promise((resolve, reject) => {
        if (file === null || typeof FileReader === 'undefined') { reject(new Error('no file')); return }
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(new Error('could not read file'))
        reader.readAsDataURL(file)
      })
    }

    /** Read a workspace file chosen through Plaza's Open dialog as UTF-8 text. */
    async function readWorkspaceText(sessionId, path) {
      if (sessionId === null || sessionId === undefined) throw new Error('No active Session to read the configuration file.')
      if (remote === null || remote.workspaceFiles === null || remote.workspaceFiles === undefined) {
        throw new Error('Workspace file access is unavailable.')
      }
      const controller = new AbortController()
      const result = await remote.workspaceFiles.readBytes(sessionId, { path }, {}, controller.signal)
      if (!result.ok) throw new Error((result.error && result.error.message) || 'Could not read the configuration file.')
      return new TextDecoder('utf-8', { fatal: false }).decode(result.value.data)
    }

    /** Fetch an http(s) URL into a data URL, or resolve data URLs through. */
    async function urlToDataUrl(url) {
      const s = String(url ?? '').trim()
      if (s === '') throw new Error('empty URL')
      if (s.startsWith('data:')) return s
      const response = await fetch(s)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      return new Promise((resolve, reject) => {
        if (typeof FileReader === 'undefined') { reject(new Error('no FileReader')); return }
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(new Error('could not read response'))
        reader.readAsDataURL(blob)
      })
    }

    /**
     * Seed the built-in FOAF card's demo thumbnail exactly once: download the
     * image and cache it into the configured thumbnail directory (or the host
     * default `~/.dsh/thumbnails`), then persist it as a normal `nodeThumbnails`
     * entry so it can be removed or replaced like any other. Returns a new
     * record when it changed something, or `null` when there is nothing to do.
     */
    async function seedDemoThumbnail(data) {
      const record = data ?? {}
      if (record.demoThumbnailSeeded === true) return null
      const url = typeof record.url === 'string' ? record.url.trim() : ''
      if (url !== DEFAULT_RDF_URL) return null

      const existing = record.nodeThumbnails !== null && typeof record.nodeThumbnails === 'object'
        ? record.nodeThumbnails[DEMO_THUMBNAIL.nodeId]
        : null
      // Never overwrite a thumbnail the user or an agent already set for this
      // node — just mark seeded so we stop trying.
      if (existing !== null && existing !== undefined && typeof existing.src === 'string' && existing.src !== '') {
        return { ...record, demoThumbnailSeeded: true }
      }

      try {
        const dataUrl = await urlToDataUrl(DEMO_THUMBNAIL.src)
        const dir = typeof record.thumbnailDir === 'string' ? record.thumbnailDir.trim() : ''
        const response = await fetch('/api/kgv-thumbnails/thumbnail', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir, nodeId: DEMO_THUMBNAIL.nodeId, dataUrl }),
        })
        if (response.ok) {
          const result = await response.json()
          if (typeof result.url === 'string' && result.url !== '') {
            const next = {
              ...record,
              demoThumbnailSeeded: true,
              nodeThumbnails: { ...(record.nodeThumbnails ?? {}), [DEMO_THUMBNAIL.nodeId]: { src: result.url, offsetX: 0, offsetY: 0 } },
            }
            if (typeof result.dir === 'string' && result.dir !== '') next.thumbnailDir = result.dir
            return next
          }
        }
      } catch (error) {
        console.warn('dsh-kgv: failed to seed demo thumbnail', error)
      }
      // Download/cache failed: don't mark seeded so it retries on a later load.
      return null
    }

    function loadEngineDeps() {
      return Promise.all([import(SIGMA_URL), import(GRAPHOLOGY_URL), import(FORCE_ATLAS2_URL), import(EXPORT_IMAGE_URL), import(SIGMA_RENDERING_URL)])
        .then(([sigmaMod, graphMod, fa2Mod, exportMod, renderingMod]) => ({
          Sigma: sigmaMod.default,
          MultiDirectedGraph: graphMod.MultiDirectedGraph,
          forceAtlas2: fa2Mod.default,
          drawOnCanvas: exportMod.drawOnCanvas,
          createEdgeArrowProgram: renderingMod.createEdgeArrowProgram,
        }))
    }

    // ---------------------------------------------------------------------
    // Chunk + domain loaders (memoized)
    // ---------------------------------------------------------------------
    // NOTE: package-local chunks are cache-busted by the *entry* rev (this
    // file). When you change any `client.*.js` chunk, also touch this file so
    // the entry rev bumps and the browser refetches the changed chunk.
    // (rev bump: reject oversized local files with a clear error)
    const chunkCache = new Map()
    function loadChunk(name) {
      if (!chunkCache.has(name)) chunkCache.set(name, require.async(`./client.${name}.js`))
      return chunkCache.get(name)
    }

    let domainPromise = null
    function loadDomain() {
      if (domainPromise === null) {
        domainPromise = (async () => {
          const rdf = await loadChunk('rdf')
          const ontology = await loadChunk('ontology')
          const semantic = await loadChunk('semantic')
          const slicing = await loadChunk('slicing')
          const parser = rdf.createRdfParsers(() => import(rdf.N3_URL), () => import(rdf.RDFXML_URL))
          return { rdf, ontology, semantic, slicing, parser }
        })().catch((error) => { domainPromise = null; throw error })
      }
      return domainPromise
    }

    let engineApiPromise = null
    function loadEngineApi() {
      if (engineApiPromise === null) engineApiPromise = loadChunk('engine')
      return engineApiPromise
    }

    /**
     * Load an RDF document through the Host streaming parser
     * (`/api/kgv-source/parse`). The Host streams the source (local path or
     * http(s) URL) server-side — no whole-file string, no browser memory cap —
     * bounds ingestion with `limit`, caches the index, and returns the parsed
     * `KnowledgeGraph`.
     */
    async function loadRdfServer(source) {
      const isUrl = /^https?:\/\//i.test(String(source.url ?? ''))
      const body = { format: source.format ?? 'auto', limit: source.limit ?? DEFAULT_SERVER_LIMIT }
      if (isUrl) body.url = source.url
      else body.path = source.url
      const response = await fetch('/api/kgv-source/parse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        throw new Error(err.error || `HTTP ${response.status}`)
      }
      const parsed = await response.json()
      if (parsed === null || typeof parsed !== 'object' || parsed.kg === null || typeof parsed.kg !== 'object') {
        throw new Error('server parse returned no graph')
      }
      return normalizeServerKg(parsed.kg)
    }

    /**
     * The Host returns `namedGraphs` / `namespaces` as arrays, but a stale
     * cached payload (or any other source) could yield a non-iterable `{}`.
     * Normalize them to arrays so the editor's `[...kg.namespaces]` never throws.
     */
    function normalizeServerKg(kg) {
      const toList = (value) => {
        if (Array.isArray(value)) return value
        if (value !== null && typeof value === 'object' && typeof value[Symbol.iterator] === 'function') return [...value]
        return []
      }
      return { ...kg, namedGraphs: toList(kg.namedGraphs), namespaces: toList(kg.namespaces) }
    }

    // ---------------------------------------------------------------------
    // Small helpers
    // ---------------------------------------------------------------------
    function hashString(text) {
      let hash = 5381
      for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
      return String(hash >>> 0)
    }

    function sourceKey(source) {
      if (source.kind === 'text') return `text\u0000${hashString(source.text)}\u0000${source.format ?? 'auto'}`
      return `url\u0000${source.url}\u0000${source.format ?? 'auto'}`
    }

    /** Domain-independent source key from a persisted record (for viewState tagging). */
    function sourceKeyFor(data) {
      if (typeof data.inline === 'string' && data.inline.trim() !== '') {
        return sourceKey({ kind: 'text', text: data.inline, format: data.format ?? 'auto', baseIRI: data.baseIRI })
      }
      if (typeof data.url === 'string' && data.url.trim() !== '') {
        return sourceKey({ kind: 'url', url: data.url.trim(), format: data.format ?? 'auto' })
      }
      return ''
    }

    function ontologyLabel(ontology, id) {
      if (ontology.labels.has(id)) return ontology.labels.get(id)
      const node = ontology.nodeById.get(id)
      if (node !== undefined && typeof node.label === 'string' && node.label !== '') return node.label
      return typeof id === 'string' ? id : String(id ?? '')
    }

    function prettifyIri(domain, iri) {
      if (domain !== null && domain.rdf !== null && typeof domain.rdf.prettify === 'function') return domain.rdf.prettify(iri)
      return typeof iri === 'string' ? iri : String(iri ?? '')
    }

    function isExternalIri(value) {
      return typeof value === 'string' && /^https?:\/\//i.test(value)
    }

    // Raw RDF documents (as opposed to JSON configuration files) are recognized
    // by their extension so a file chosen through Plaza's Open button or the
    // editor's file explorer can be loaded directly.
    const RDF_FILE_PATTERN = /\.(ttl|turtle|n3|nt|trig|rdf|rdfxml|owl|xml)$/i

    function isRdfFileName(path) {
      return RDF_FILE_PATTERN.test(String(path ?? ''))
    }

    function basename(path) {
      const parts = String(path ?? '').split(/[\\/]/)
      return parts[parts.length - 1] || String(path ?? '')
    }

    /** Join an absolute directory and a child name with `/`. */
    function joinPath(dir, name) {
      const base = String(dir ?? '')
      const child = String(name ?? '')
      if (base === '') return child
      if (child === '') return base
      return base.endsWith('/') ? `${base}${child}` : `${base}/${child}`
    }

    /** Parent directory of an absolute path; `/` for a top-level entry. */
    function parentPath(path) {
      const trimmed = String(path ?? '').replace(/\/+$/, '')
      const idx = trimmed.lastIndexOf('/')
      return idx <= 0 ? '/' : trimmed.slice(0, idx)
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    // ---------------------------------------------------------------------
    // Per-tab store (visualization state management)
    // ---------------------------------------------------------------------
    const DEFAULT_VIEW_STATE = () => ({ level: 'overview', focusId: null, maxHops: DEFAULT_HOPS, filter: { classes: [], relations: [], text: '' }, slice: null })

    // Shared domain cache: parsing is the expensive part, dedupe it globally.
    const domainCache = new Map()
    const domainInflight = new Map()
    const CACHE_LIMIT = 8

    function createStore() {
      let state = { status: 'idle', error: null, kg: null, ontology: null, viewState: DEFAULT_VIEW_STATE() }
      let loadedKey = null
      const listeners = new Set()

      function set(patch) {
        state = { ...state, ...patch }
        for (const listener of listeners) listener()
      }

      function setViewState(next) {
        const viewState = typeof next === 'function' ? next(state.viewState) : next
        state = { ...state, viewState }
        for (const listener of listeners) listener()
      }

      async function load(source) {
        const key = sourceKey(source)
        // Re-entering the same source keeps the current graph and navigation
        // (viewState) instead of resetting to the overview. A source change or a
        // first load falls through and resets the view as before.
        if (key === loadedKey && state.kg !== null) {
          return { kg: state.kg, ontology: state.ontology }
        }
        loadedKey = key
        if (domainCache.has(key)) {
          const cached = domainCache.get(key)
          set({ status: 'ready', error: null, kg: cached.kg, ontology: cached.ontology })
          setViewState(DEFAULT_VIEW_STATE())
          return cached
        }
        if (domainInflight.has(key)) return domainInflight.get(key)

        set({ status: 'loading', error: null })
        const task = (async () => {
          const { rdf, parser, ontology } = await loadDomain()
          let kg
          if (source.kind === 'text') {
            kg = await rdf.parseRdfText(source.text, source.format, { parser, baseIRI: source.baseIRI })
          } else if (source.serverLoad === true) {
            kg = await loadRdfServer(source)
          } else {
            kg = await rdf.fetchRdf(source.url, source.format, { parser })
          }
          const ont = ontology.buildOntology(kg)
          const result = { kg, ontology: ont }
          domainCache.set(key, result)
          while (domainCache.size > CACHE_LIMIT) domainCache.delete(domainCache.keys().next().value)
          return result
        })()
        domainInflight.set(key, task)
        try {
          const result = await task
          set({ status: 'ready', error: null, kg: result.kg, ontology: result.ontology })
          setViewState(DEFAULT_VIEW_STATE())
          return result
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          set({ status: 'error', error: message })
          throw error
        } finally {
          domainInflight.delete(key)
        }
      }

      return {
        getSnapshot: () => state,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        setViewState,
        load,
      }
    }

    const stores = new Map()
    function getStore(providerId) {
      if (!stores.has(providerId)) stores.set(providerId, createStore())
      return stores.get(providerId)
    }

    function useStore(store) {
      const [snapshot, setSnapshot] = React.useState(() => store.getSnapshot())
      React.useEffect(() => store.subscribe(() => setSnapshot(store.getSnapshot())), [store])
      return snapshot
    }

    // ---------------------------------------------------------------------
    // Strings
    // ---------------------------------------------------------------------
    const en = {
      loading: 'Loading knowledge graph…',
      loadError: 'Could not load the knowledge graph',
      loadFailed: 'Load failed',
      empty: 'No RDF triples found in this source.',
      nodesEdges: (nodes, edges) => `${nodes} nodes · ${edges} edges`,
      showing: (shown, total) => (shown === total ? '' : ` · showing ${shown} of ${total}`),
      legendClass: 'Class',
      legendResource: 'Entity',
      legendBlank: 'Blank node',
      legendGhost: 'Neighbour',
      back: 'Back',
      overview: 'Overview',
      selectedHint: 'Click a node to focus it · double-click to open it · click empty space to clear',
      relationshipsLabel: 'Relationships',
      clearSelection: 'Clear selection',
      selectionHint: 'Shift/Ctrl+click to select nodes · click empty space to clear',
      selectedCount: (n) => `${n} selected`,
      colorsLabel: 'Colors',
      nodeColorsLabel: 'Node colors',
      edgeColorsLabel: 'Link colors',
      edgeDirect: 'Relationship',
      edgeAggregate: 'Aggregated link',
      edgeHierarchy: 'Hierarchy',
      edgeType: 'Type link',
      resetColors: 'Reset',
      thumbnailsDirLabel: 'Thumbnails directory',
      thumbnailsDirPlaceholder: 'Directory to cache thumbnail images',
      thumbnailsDirDefaultHint: 'Leave blank to use:',
      thumbnailLabel: 'Thumbnail',
      thumbnailUpload: 'Upload image',
      thumbnailFromUrl: 'URL',
      thumbnailSetUrl: 'Set from URL',
      thumbnailRemove: 'Remove thumbnail',
      thumbnailOffsetX: 'Offset X',
      thumbnailOffsetY: 'Offset Y',
      propsLabel: 'Properties',
      cardLabel: 'Card',
      cardIdLabel: 'Card ID',
      cardNoRelationships: 'No relationships.',
      typeLabel: 'Type',
      namespacePrefix: 'prefix',
      sameAsLabel: 'owl:sameAs',
      configHint: 'Use Open in the top bar to import a JSON configuration (metadata and RDF URL) or a raw RDF file. The imported source loads automatically.',
      configImportFailed: 'Could not import configuration',
      configInvalidJson: 'The configuration file is not valid JSON.',
      sourceLabel: 'RDF data',
      sourcePlaceholder: 'https://…/graph.ttl or /path/to/graph.ttl',
      sourceHint: 'Enter an http(s) URL or a local file path, or browse the filesystem. Local paths stream through the Host parser; URLs load in the browser unless "Load on the server" is enabled.',
      browse: 'Browse files',
      explorerTitle: 'Choose an RDF file',
      explorerHome: 'Home',
      explorerUp: 'Up',
      explorerGo: 'Go',
      explorerPathPlaceholder: 'Type a folder path and press Enter',
      explorerSearchPlaceholder: 'Search files under this folder',
      explorerLoading: 'Reading…',
      explorerEmpty: 'Empty directory',
      explorerNoSession: 'No active Session, so files cannot be listed.',
      explorerUnavailable: 'File explorer is unavailable (terminal access is not available).',
      explorerError: 'Could not list files',
      explorerTruncated: 'Showing the first 200 results; narrow the search to see the rest.',
      explorerListingTruncated: 'Too many entries; showing only the first 2000.',
      explorerSearchResults: (n) => `${n} result${n === 1 ? '' : 's'}`,
      explorerSearchEmpty: 'No matching files.',
      explorerSearchError: 'Search failed',
      explorerShowHidden: 'Hidden',
      explorerClose: 'Close',
      explorerFileHint: 'Select an RDF file to load it.',
      formatLabel: 'Format',
      load: 'Load',
      fileLoaded: 'Loaded from file',
      loadingAction: 'Loading…',
      example: 'Load example ontology',
      extract: 'Extract corpora',
      extracting: 'Extracting…',
      corporaLabel: 'LLM-readable corpora',
      corporaPlaceholder: 'Extract the graph as text an LLM can read.',
      summaryLabel: 'Graph summary',
      metadataLabel: 'Configuration metadata',
      noSummary: 'Load a source to see its summary.',
      errorHint: 'The persisted record could not be loaded; edits will overwrite it.',
      formatAuto: 'Auto-detect (Turtle / N3 / N-Triples / RDF/XML)',
      formatN3: 'Turtle / N3',
      formatNTriples: 'N-Triples',
      formatRdfXml: 'RDF/XML (.owl, .rdf)',
      entitiesLabel: 'Entities',
      relationsLabel: 'Relations',
      literalsLabel: 'Literal values',
      classesLabel: 'Classes',
      instancesLabel: 'Instances',
      propertiesLabel: 'Properties',
      ontologyLabel: 'Ontology',
      noClasses: 'No ontology classes detected in this source.',
      filtersLabel: 'Semantic filters',
      filterClass: 'Class',
      filterRelation: 'Relation',
      filterText: 'Search label',
      displayLabel: 'Display',
      maxHopsLabel: 'Max hops (entity focus)',
      maxHopsHint: 'Relationship hops to expand from a focused entity.',
      allOption: 'All',
      exampleLoaded: 'Example ontology loaded (in-memory).',
      emptyFocus: 'No focus selected.',
      untyped: 'untyped',
      legendCluster: 'Group / cluster',
      edgeAxiom: 'OWL axiom',
      edgeShape: 'SHACL shape',
      sliceLabel: 'Slicing',
      sliceApply: 'Apply slice',
      sliceClear: 'Clear slice',
      sliceStrategy: 'Strategy',
      sliceStrategySemantic: 'Semantic (class / predicate / namespace / graph)',
      sliceStrategyStructural: 'Structural (entity neighbourhood)',
      sliceStrategySummarize: 'Summarize (signature clustering)',
      sliceStrategySparql: 'SPARQL query',
      sliceStrategyShacl: 'SHACL shapes',
      sliceStrategyOwl: 'OWL axioms',
      sliceGroupBy: 'Group by',
      sliceGroupByNone: 'None (filter only)',
      sliceGroupByClass: 'Class',
      sliceGroupByNamespace: 'Namespace',
      sliceGroupByNamedGraph: 'Named graph',
      sliceGroupByPredicate: 'Predicate usage',
      sliceClassFilter: 'Class filter',
      slicePredicateFilter: 'Predicate filter',
      sliceNamespaceFilter: 'Namespace filter (IRIs, comma-separated)',
      sliceNamedGraphFilter: 'Named graph filter',
      sliceFocus: 'Focus entity (IRI)',
      sliceFocusHint: 'Leave blank to use the currently selected node.',
      sliceDepth: 'Traversal depth',
      sliceNodeBudget: 'Node budget',
      slicePredicateLimits: 'Predicate expansion limits (JSON {predIRI: max})',
      sliceMaxClusters: 'Max clusters',
      sliceQuery: 'SPARQL SELECT query',
      sliceQueryHint: 'Basic graph patterns, FILTER regex/equality, LIMIT/OFFSET.',
      sliceSummaryGroupBy: 'Signature',
      sliceSummaryType: 'Semantic (type)',
      sliceSummaryStructure: 'Structural (predicate role)',
      sliceSummaryFull: 'Semantic + structural',
      sliceActive: (strategy) => `Slice: ${strategy}`,
      sliceNoShapes: 'No SHACL shapes detected in this source.',
      sliceShapes: (n) => `${n} shape${n === 1 ? '' : 's'} detected`,
      sliceExpandHint: 'Double-click a group/cluster node to expand its members.',
      serverLoadLabel: 'Load on the server (streaming, no size limit)',
      serverLoadHint: 'Accepts an http(s) URL or a local filesystem path. The file is streamed and parsed in chunks; the graph is bounded by the quad limit below.',
      serverLimitLabel: 'Quad limit (server load)',
      serverLimitHint: 'Max triples to ingest from the source (soft prefix bound).',
      sliceShapeIds: 'Shape IRIs (comma-separated, blank = all)',
      sliceOwlHint: 'OWL class/property axioms and restrictions are grouped into semantic units.',
    }

    const FORMATS = [
      { value: 'auto', label: en.formatAuto },
      { value: 'text/n3', label: en.formatN3 },
      { value: 'application/n-triples', label: en.formatNTriples },
      { value: 'application/rdf+xml', label: en.formatRdfXml },
    ]

    // Human-readable slice-strategy labels (canvas breadcrumb + editor select).
    const SLICE_LABELS = {
      semantic: en.sliceStrategySemantic,
      structural: en.sliceStrategyStructural,
      summarize: en.sliceStrategySummarize,
      sparql: en.sliceStrategySparql,
      shacl: en.sliceStrategyShacl,
      owl: en.sliceStrategyOwl,
    }

    function sliceBreadcrumb(sliceReq) {
      const label = SLICE_LABELS[sliceReq?.strategy] ?? String(sliceReq?.strategy ?? 'slice')
      return [
        { id: null, label: en.overview, level: 'overview' },
        { id: null, label, level: 'slice' },
      ]
    }

    // ---------------------------------------------------------------------
    // Styles
    // ---------------------------------------------------------------------
    const styles = h('style', null, `
      .dsw-kgv-canvas { position: absolute; inset: 0; overflow: hidden;
        background-color: var(--dsw-alias-bg-base); }
      .dsw-kgv-canvas-frame { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
      .dsw-kgv-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
        padding: 24px; text-align: center; font-size: calc(13px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-base); }
      .dsw-kgv-topbar { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; align-items: center;
        gap: 6px; z-index: 2; pointer-events: none; }
      .dsw-kgv-topbar > * { pointer-events: auto; }
      .dsw-kgv-breadcrumb { display: inline-flex; align-items: center; gap: 2px; flex-wrap: wrap;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 2px 4px; max-width: 54%; }
      .dsw-kgv-crumb { appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); padding: 1px 6px; border-radius: 5px; cursor: pointer; white-space: nowrap; }
      .dsw-kgv-crumb:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.08)); }
      .dsw-kgv-crumb-active { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .dsw-kgv-crumb-sep { color: var(--dsw-alias-label-secondary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); padding: 0 1px; }
      .dsw-kgv-back { appearance: none; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); padding: 1px 8px; border-radius: 8px; cursor: pointer; }
      .dsw-kgv-back:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-namespace { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 36%;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 2px 8px; font-size: calc(11px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); white-space: nowrap;
        color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-ns-key { flex: none; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-ns-prefix { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        color: var(--dsw-alias-label-primary); font-weight: 600; }
      .dsw-kgv-ns-sep { flex: none; color: var(--dsw-alias-label-secondary); opacity: 0.6; }
      .dsw-kgv-ns-uri { min-width: 0; overflow: hidden; text-overflow: ellipsis;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-badge { position: absolute; top: 10px; right: 10px; font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1));
        padding: 0 8px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); z-index: 2; }
      .dsw-kgv-legend { position: absolute; bottom: 10px; left: 10px; display: flex; gap: 12px; flex-wrap: wrap;
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        padding: 4px 10px; border-radius: 8px; z-index: 2; }
      .dsw-kgv-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
      .dsw-kgv-legend-dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
      .dsw-kgv-selected { position: absolute; top: 44px; left: 10px; width: 288px; max-width: calc(100vw - 20px);
        max-height: 70%; overflow-y: auto; background: var(--dsw-alias-bg-layer-2);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px;
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-primary); z-index: 2; box-shadow: 0 4px 16px rgba(0,0,0,0.18); }
      .dsw-kgv-selected-head { display: flex; align-items: flex-start; gap: 8px; }
      .dsw-kgv-selected-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; margin-top: 4px;
        box-shadow: 0 0 0 3px var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.12)); }
      .dsw-kgv-selected-title-wrap { flex: 1; min-width: 0; }
      .dsw-kgv-selected-title { font-weight: 600; font-size: calc(13px * var(--dsw-plaza-font-scale, 1)); line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); word-break: break-word; }
      .dsw-kgv-selected-kind-chip { display: inline-block; margin-top: 4px; font-size: calc(10px * var(--dsw-plaza-font-scale, 1)); line-height: calc(16px * var(--dsw-plaza-font-scale, 1));
        padding: 0 7px; border-radius: 8px; color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.12)); font-weight: 600; letter-spacing: 0.02em; }
      .dsw-kgv-selected-meta { margin-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 8px; }
      .dsw-kgv-meta-row { display: flex; gap: 8px; align-items: baseline; }
      .dsw-kgv-meta-key { flex: none; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-meta-val { color: var(--dsw-alias-label-primary); font-weight: 500; word-break: break-word; }
      .dsw-kgv-selected-section { margin-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 8px; }
      .dsw-kgv-selected-section-title { font-size: calc(10px * var(--dsw-plaza-font-scale, 1)); font-weight: 600; letter-spacing: 0.06em;
        text-transform: uppercase; color: var(--dsw-alias-label-secondary); margin-bottom: 6px; }
      .dsw-kgv-prop { margin-bottom: 6px; }
      .dsw-kgv-prop:last-child { margin-bottom: 0; }
      .dsw-kgv-prop-name { font-size: calc(11px * var(--dsw-plaza-font-scale, 1)); line-height: calc(15px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-prop-value { line-height: calc(17px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-primary); word-break: break-word; }
      .dsw-kgv-sameas .dsw-kgv-selected-section-title { color: #7cc4ff; }
      .dsw-kgv-sameas-row { display: flex; align-items: flex-start; gap: 7px; padding: 6px 9px; margin-bottom: 6px;
        background: rgba(124,196,255,0.08); border: 1px solid rgba(124,196,255,0.22); border-radius: 7px; }
      .dsw-kgv-sameas-row:last-child { margin-bottom: 0; }
      .dsw-kgv-sameas-arrow { flex: none; color: #7cc4ff; font-weight: 700; line-height: calc(17px * var(--dsw-plaza-font-scale, 1)); }
      .dsw-kgv-sameas-body { min-width: 0; }
      .dsw-kgv-sameas-value { color: #d6ebff; font-weight: 600; text-decoration: none; word-break: break-all; }
      .dsw-kgv-sameas-value:hover { color: #ffffff; text-decoration: underline; }
      .dsw-kgv-sameas-iri { display: block; color: var(--dsw-alias-label-secondary); font-size: calc(11px * var(--dsw-plaza-font-scale, 1));
        word-break: break-all; margin-top: 1px; }
      .dsw-kgv-selected-hint { color: var(--dsw-alias-label-secondary); margin-top: 10px; padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l1); opacity: 0.75; line-height: calc(16px * var(--dsw-plaza-font-scale, 1)); }
      .dsw-kgv-relations { position: absolute; top: 44px; left: 10px; max-width: 300px; max-height: 62%;
        overflow-y: auto; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 8px 10px; font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-primary);
        z-index: 2; box-shadow: 0 2px 12px rgba(0,0,0,0.14); }
      .dsw-kgv-relations-title { font-weight: 600; margin-bottom: 6px; }
      .dsw-kgv-relations-pair { margin-bottom: 8px; }
      .dsw-kgv-relations-head { font-weight: 600; margin-bottom: 2px; word-break: break-word; }
      .dsw-kgv-relations-line { color: var(--dsw-alias-label-secondary); padding-left: 8px; word-break: break-word; line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); }
      .dsw-kgv-relations-clear { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1));
        line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); padding: 1px 8px; border-radius: 6px; cursor: pointer; margin-top: 6px; }
      .dsw-kgv-relations-clear:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-thumb-preview { width: 34px; height: 34px; border-radius: 50%; object-fit: cover;
        border: 1.5px solid var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.2)); }
      .dsw-kgv-thumb-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
      .dsw-kgv-thumb-offsets { display: flex; gap: 8px; margin-top: 6px; }
      .dsw-kgv-thumb-offsets label { flex: 1; }
      .dsw-kgv-thumb-offsets input { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); padding: 2px 6px; }
      .dsw-kgv-thumb-input { flex: 1; min-width: 0; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); padding: 2px 6px; }
      .dsw-kgv-thumb-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1));
        line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); padding: 1px 7px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
      .dsw-kgv-thumb-btn:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-field { margin-bottom: 12px; }
      .dsw-kgv-label { display: block; font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary); margin-bottom: 4px; }
      .dsw-kgv-input, .dsw-kgv-select, .dsw-kgv-textarea { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: calc(13px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); padding: 4px 8px; }
      .dsw-kgv-source-row { display: flex; align-items: center; gap: 6px; }
      .dsw-kgv-source-row .dsw-kgv-input { flex: 1; min-width: 0; }
      .dsw-kgv-browse { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
        font-size: calc(13px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); padding: 4px 9px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
      .dsw-kgv-browse:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-browse:disabled { opacity: 0.55; cursor: default; }
      .dsw-kgv-modal-backdrop { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center;
        justify-content: center; padding: 24px; background: rgba(0,0,0,0.45); }
      .dsw-kgv-explorer { width: min(680px, 100%); max-height: min(70vh, 640px); display: flex; flex-direction: column;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
        box-shadow: 0 12px 40px rgba(0,0,0,0.35); font-size: calc(13px * var(--dsw-plaza-font-scale, 1)); overflow: hidden; }
      .dsw-kgv-explorer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsw-kgv-explorer-title { font-weight: 600; font-size: calc(13px * var(--dsw-plaza-font-scale, 1)); }
      .dsw-kgv-explorer-close { appearance: none; border: 0; background: transparent;
        color: var(--dsw-alias-label-secondary); font-size: calc(18px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1));
        padding: 0 4px; cursor: pointer; border-radius: 5px; }
      .dsw-kgv-explorer-close:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
      .dsw-kgv-explorer-search { padding: 8px 12px 0; }
      .dsw-kgv-explorer-search .dsw-kgv-input { width: 100%; }
      .dsw-kgv-explorer-toolbar { display: flex; align-items: center; gap: 4px; padding: 8px 12px;
        border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsw-kgv-explorer-navbtn { appearance: none; border: 1px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); min-width: 24px; padding: 1px 7px;
        border-radius: 6px; cursor: pointer; }
      .dsw-kgv-explorer-navbtn:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-explorer-navbtn:disabled { opacity: 0.55; cursor: default; }
      .dsw-kgv-explorer-pathfield { flex: 1; min-width: 0; font-size: calc(12px * var(--dsw-plaza-font-scale, 1));
        line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); padding: 2px 6px; }
      .dsw-kgv-explorer-hidden { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
        font-size: calc(11px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary); cursor: pointer; }
      .dsw-kgv-explorer-list { flex: 1; min-height: 0; overflow: auto; padding: 6px; }
      .dsw-kgv-explorer-row { appearance: none; border: 0; background: transparent; display: flex; align-items: center;
        gap: 6px; width: 100%; text-align: left; color: var(--dsw-alias-label-primary);
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(24px * var(--dsw-plaza-font-scale, 1)); padding: 2px 8px; border-radius: 5px; cursor: pointer; }
      .dsw-kgv-explorer-row:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsw-kgv-explorer-row:disabled { opacity: 0.55; cursor: default; }
      .dsw-kgv-explorer-row-kind { flex: none; width: 16px; text-align: center; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-explorer-row-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsw-kgv-explorer-row-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        color: var(--dsw-alias-label-secondary); font-size: calc(11px * var(--dsw-plaza-font-scale, 1)); }
      .dsw-kgv-explorer-note { padding: 9px 12px; color: var(--dsw-alias-label-secondary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); }
      .dsw-kgv-explorer-note-error { color: var(--dsw-alias-state-error-primary); }
      .dsw-kgv-explorer-footer { display: flex; align-items: center; gap: 8px; padding: 8px 12px;
        border-top: 1px solid var(--dsw-alias-border-l1); font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-button { appearance: none; width: 100%; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: calc(13px * var(--dsw-plaza-font-scale, 1));
        line-height: calc(24px * var(--dsw-plaza-font-scale, 1)); padding: 4px 10px; border-radius: 6px; cursor: pointer; }
      .dsw-kgv-button:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-button:disabled { opacity: 0.55; cursor: default; }
      .dsw-kgv-stats { margin-top: 12px; }
      .dsw-kgv-stats-box { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(18px * var(--dsw-plaza-font-scale, 1)); padding: 8px; }
      .dsw-kgv-metadata-box { margin: 0; width: 100%; max-height: 160px; overflow: auto; box-sizing: border-box;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: calc(11px * var(--dsw-plaza-font-scale, 1)); line-height: calc(16px * var(--dsw-plaza-font-scale, 1)); padding: 8px; white-space: pre-wrap; word-break: break-word; }
      .dsw-kgv-corpora { margin-top: 12px; }
      .dsw-kgv-corpora-box { width: 100%; box-sizing: border-box; min-height: 90px; resize: vertical;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(18px * var(--dsw-plaza-font-scale, 1));
        font-family: inherit; padding: 8px; }
      .dsw-kgv-hint { font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-secondary); margin-top: 8px; word-break: break-word; }
      .dsw-kgv-hint-error { color: var(--dsw-alias-state-error-primary); }
      .dsw-kgv-section { margin-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 12px; }
      .dsw-kgv-tree { margin: 0; padding: 0; list-style: none; }
      .dsw-kgv-tree-row { appearance: none; border: 0; background: transparent; display: flex; align-items: center; gap: 6px;
        width: 100%; text-align: left; color: var(--dsw-alias-label-primary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(22px * var(--dsw-plaza-font-scale, 1));
        padding: 1px 6px; border-radius: 5px; cursor: pointer; }
      .dsw-kgv-tree-row:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsw-kgv-tree-count { color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-tree-node { padding-left: 12px; }
      .dsw-kgv-inline-buttons { display: flex; gap: 8px; }
      .dsw-kgv-inline-buttons .dsw-kgv-button { flex: 1; }
      .dsw-kgv-palette-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
      .dsw-kgv-palette-head .dsw-kgv-label { margin-bottom: 0; }
      .dsw-kgv-reset { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1));
        line-height: calc(20px * var(--dsw-plaza-font-scale, 1)); padding: 0 8px; border-radius: 6px; cursor: pointer; }
      .dsw-kgv-reset:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-palette-row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
      .dsw-kgv-palette-name { flex: 1; font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); color: var(--dsw-alias-label-primary); }
      .dsw-kgv-foldable { border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsw-kgv-foldable:last-child { border-bottom: 0; }
      .dsw-kgv-foldable-head { appearance: none; -webkit-appearance: none; border: 0; background: transparent;
        display: flex; align-items: center; gap: 6px; width: 100%; text-align: left;
        color: var(--dsw-alias-label-primary); font-size: calc(12px * var(--dsw-plaza-font-scale, 1)); line-height: calc(22px * var(--dsw-plaza-font-scale, 1));
        padding: 3px 0; cursor: pointer; border-radius: 5px; }
      .dsw-kgv-foldable-head:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsw-kgv-foldable-caret { display: inline-block; width: 12px; text-align: center;
        color: var(--dsw-alias-label-secondary); font-size: calc(11px * var(--dsw-plaza-font-scale, 1));
        transition: transform 0.15s ease; transform: rotate(-90deg); }
      .dsw-kgv-foldable-open .dsw-kgv-foldable-caret { transform: rotate(0deg); }
      .dsw-kgv-foldable-title { font-weight: 600; }
      .dsw-kgv-foldable-body { padding: 4px 0 8px 18px; }
      .dsw-kgv-color { appearance: none; -webkit-appearance: none; border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 6px; width: 40px; height: 22px; padding: 0; background: transparent; cursor: pointer; }
      .dsw-kgv-color::-webkit-color-swatch-wrapper { padding: 0; }
      .dsw-kgv-color::-webkit-color-swatch { border: none; border-radius: 4px; }
    `)

    // ---------------------------------------------------------------------
    // Canvas
    // ---------------------------------------------------------------------
    function KnowledgeGraphCanvas({ record, status, onChange, plaza, providerId, tabId, sessionId, registerCapture, registerSerialize, registerOpenFile }) {
      const store = getStore(providerId)
      const snapshot = useStore(store)

      const hostRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const domainRef = React.useRef(null)
      const viewRef = React.useRef(null)
      const [engineReady, setEngineReady] = React.useState(false)
      const [domainReady, setDomainReady] = React.useState(false)
      const [viewMeta, setViewMeta] = React.useState(null)
      const [selected, setSelected] = React.useState(null)
      const [selection, setSelection] = React.useState([])
      const [thumbUrl, setThumbUrl] = React.useState('')
      const [thumbError, setThumbError] = React.useState(null)
      const [sharedEntities, setSharedEntities] = React.useState([])
      const cardOverlayRef = React.useRef({ nodes: [], edges: [] })
      const [cardOverlayVersion, setCardOverlayVersion] = React.useState(0)
      const selectionRef = React.useRef([])
      selectionRef.current = selection

      const data = record ?? {}
      const dataRef = React.useRef(data)
      dataRef.current = data
      const nodeColors = mergeNodeColors(data.nodeColors)
      const nodeColorsRef = React.useRef(nodeColors)
      nodeColorsRef.current = nodeColors
      const edgeColors = mergeEdgeColors(data.edgeColors)
      const edgeColorsRef = React.useRef(edgeColors)
      edgeColorsRef.current = edgeColors
      const thumbnails = normalizeThumbnails(data.nodeThumbnails)
      const thumbnailsRef = React.useRef(thumbnails)
      thumbnailsRef.current = thumbnails

      // Expose the current configuration (the persisted record plus the live
      // navigation viewState) to Plaza's "Save configuration" button.
      const serializeRef = React.useRef(null)
      serializeRef.current = () => ({ ...data, viewState: store.getSnapshot().viewState })
      React.useEffect(() => {
        if (typeof registerSerialize !== 'function') return
        registerSerialize(() => serializeRef.current())
        return () => registerSerialize(null)
      }, [registerSerialize])

      // Plaza's top-bar Open button calls this handler. A JSON configuration
      // carries metadata and the RDF URL and loads immediately; a raw RDF file
      // (Turtle/N3/N-Triples/RDF/XML) is streamed from the Host and loaded too.
      const openFileRef = React.useRef(null)
      openFileRef.current = async (path) => {
        const rawRdf = isRdfFileName(path)
        try {
          if (rawRdf) {
            if (sessionId === null || sessionId === undefined) throw new Error(en.explorerNoSession)
            if (remote === null || remote.workspaceFiles === null || remote.workspaceFiles === undefined
              || typeof remote.workspaceFiles.stat !== 'function') {
              throw new Error(en.explorerUnavailable)
            }
            const controller = new AbortController()
            const stat = await remote.workspaceFiles.stat(sessionId, { path }, controller.signal)
            if (!stat.ok) throw new Error((stat.error && stat.error.message) || en.explorerError)
            const absolutePath = stat.value.absolutePath
            const latest = dataRef.current ?? {}
            const source = {
              kind: 'url',
              url: absolutePath,
              format: 'auto',
              serverLoad: true,
              limit: latest.serverLimit,
            }
            const next = {
              ...latest,
              url: absolutePath,
              format: 'auto',
              serverLoad: true,
              serverLimit: latest.serverLimit,
              inline: undefined,
              baseIRI: undefined,
              fileName: basename(path),
              metadata: undefined,
              viewState: undefined,
              viewStateSource: undefined,
            }
            await store.load(source)
            const domain = await loadDomain()
            const snap = store.getSnapshot()
            onChange(persistSummary(next, source, snap, domain))
            setSelected(null)
            setSelection([])
            return
          }
          const { parseConfigDocument } = await loadChunk('config')
          const text = await readWorkspaceText(sessionId, path)
          let document
          try {
            document = JSON.parse(text)
          } catch {
            throw new Error(en.configInvalidJson)
          }
          const config = parseConfigDocument(document, { baseDir: parentPath(path) })
          const latest = dataRef.current ?? {}
          const base = config.record !== null ? { ...latest, ...config.record } : { ...latest }
          const source = {
            kind: 'url',
            url: config.url,
            format: config.format,
            serverLoad: config.serverLoad === true,
            limit: config.serverLimit ?? base.serverLimit,
          }
          const metadata = config.metadata !== null && config.metadata !== undefined
            ? config.metadata
            : (config.record !== null && config.record.metadata !== undefined ? config.record.metadata : null)
          const next = {
            ...base,
            url: config.url,
            format: config.format,
            serverLoad: config.serverLoad === true,
            serverLimit: source.limit,
            inline: undefined,
            baseIRI: undefined,
            fileName: undefined,
            metadata,
          }
          // Without a saved configuration record there is no persisted
          // navigation to restore for the new source.
          if (config.record === null) {
            next.viewState = undefined
            next.viewStateSource = undefined
          }
          await store.load(source)
          const domain = await loadDomain()
          const snap = store.getSnapshot()
          onChange(persistSummary(next, source, snap, domain))
          setSelected(null)
          setSelection([])
        } catch (error) {
          const label = rawRdf ? en.loadFailed : en.configImportFailed
          throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      React.useEffect(() => {
        if (typeof registerOpenFile !== 'function') return undefined
        registerOpenFile((path) => openFileRef.current(path))
        return () => registerOpenFile(null)
      }, [registerOpenFile])

      // Persist the current navigation (viewState) into the record, tagged with
      // its source key so a reload can restore it only for the same source.
      const persistViewState = (next) => {
        onChange({ ...data, viewState: next, viewStateSource: sourceKeyFor(data) })
      }

      // Create the engine once (the engine seam is behind `loadEngineApi`).
      React.useEffect(() => {
        let cancelled = false
        loadEngineApi().then((engineApi) => {
          if (cancelled || hostRef.current === null) return
          const engine = engineApi.createSigmaEngine(hostRef.current, {
            onNodeClick: (id, opts) => clickRef.current(id, opts),
            onNodeDoubleClick: (id) => dblClickRef.current(id),
            onStageClick: () => stageRef.current(),
          }, { loadDeps: loadEngineDeps, colors: nodeColorsRef.current, edgeColors: edgeColorsRef.current })
          engineRef.current = engine
          setEngineReady(true)
          if (typeof registerCapture === 'function') registerCapture(() => engine.capture())
        }).catch((error) => console.error('dsh-kgv: engine init failed', error))
        return () => {
          cancelled = true
          if (typeof registerCapture === 'function') registerCapture(null)
          const engine = engineRef.current
          engineRef.current = null
          if (engine !== null) { try { engine.destroy() } catch (error) { /* noop */ } }
        }
      }, [])

      // Apply persisted node-color overrides to the engine.
      React.useEffect(() => {
        const engine = engineRef.current
        if (engine !== null) engine.setColors(nodeColors)
      }, [data.nodeColors])

      // Apply persisted edge-color overrides to the engine.
      React.useEffect(() => {
        const engine = engineRef.current
        if (engine !== null) engine.setEdgeColors(edgeColors)
      }, [data.edgeColors])

      // Apply persisted node thumbnails to the engine.
      React.useEffect(() => {
        const engine = engineRef.current
        if (engine !== null) engine.setThumbnails(thumbnails)
      }, [data.nodeThumbnails])

      // Load the source whenever the persisted record changes (or the tab's
      // record finishes loading). `status` reflects Plaza's record load, so we
      // wait for 'ready' before acting: during panel/tab re-entry the record is
      // briefly null ('loading'), and acting then would wrongly treat an
      // existing tab as a freshly created one and reset its navigation.
      React.useEffect(() => {
        if (status !== 'ready') return
        let cancelled = false
        loadDomain().then((domain) => {
          if (cancelled) return
          domainRef.current = domain
          setDomainReady(true)
          const source = resolveSource(data, domain)
          // A freshly created tab has no persisted source, so start from the
          // top view. This also covers the delete-tab + re-add case (the record
          // is recreated empty), while re-entering an existing tab keeps its
          // last navigation via the store's same-source short-circuit.
          if (!hasSource(data)) {
            store.setViewState(DEFAULT_VIEW_STATE())
          }
          store.load(source)
            .then(async () => {
              if (cancelled) return
              setSelection([])
              let next = data
              // Restore the persisted navigation (viewState) when the source is
              // unchanged from the one it was saved for — i.e. after a page
              // reload. A source change intentionally leaves the view at the top.
              if (hasSource(data)) {
                const saved = data.viewState
                if (saved !== null && typeof saved === 'object' && data.viewStateSource === sourceKey(source)) {
                  store.setViewState({ ...DEFAULT_VIEW_STATE(), ...saved })
                }
              }
              // First auto-load (no persisted source): persist the summary so
              // Extract corpora and the host transform work immediately.
              if (!hasSource(data)) {
                const snap = store.getSnapshot()
                next = persistSummary(data, source, snap, domain)
              }
              // Seed the demo thumbnail once (downloaded + cached into the
              // thumbnail directory), turning it into a removable record entry.
              const seeded = await seedDemoThumbnail(next)
              const final = seeded !== null ? seeded : next
              if (!cancelled && final !== data) onChange(final)
            })
            .catch(() => { /* status shown from the store snapshot */ })
        }).catch((error) => console.error('dsh-kgv: domain load failed', error))
        return () => { cancelled = true }
      }, [status, data.url, data.format, data.inline])

      // Recompute + re-render the current view when kg/viewState change.
      // `opts.view` overrides recomputation (used by cluster expansion), and
      // `opts.seed`/`opts.fixed` preserve existing node positions.
      const renderRef = React.useRef(null)
      renderRef.current = async (opts) => {
        const domain = domainRef.current
        const engine = engineRef.current
        const snap = store.getSnapshot()
        if (domain === null || engine === null || snap.kg === null || snap.ontology === null) return
        let view = opts !== null && typeof opts === 'object' ? opts.view : null
        if (view === null || view === undefined) {
          const sliceReq = snap.viewState.slice
          if (sliceReq !== null && sliceReq !== undefined) {
            view = domain.slicing.slice(snap.kg, snap.ontology, sliceReq, { maxNodes: MAX_RENDER_NODES })
            view.meta.breadcrumb = sliceBreadcrumb(sliceReq)
          } else {
            view = domain.semantic.selectView(snap.kg, snap.ontology, snap.viewState, { maxNodes: MAX_RENDER_NODES })
          }
        }
        const kgNodeById = new Map((snap.kg?.nodes ?? []).map((node) => [node.id, node]))
        setSharedEntities(view.nodes.map((node) => {
          const kgNode = kgNodeById.get(node.id)
          return {
            id: node.id,
            label: node.label,
            kind: node.kind === 'class' ? 'class' : 'entity',
            iri: isExternalIri(node.id) ? node.id : '',
            props: Array.isArray(kgNode?.props) ? kgNode.props : [],
          }
        }))
        const overlay = cardOverlayRef.current
        if (overlay.nodes.length > 0) {
          const nodeIds = new Set(view.nodes.map((node) => node.id))
          const extraNodes = overlay.nodes.filter((node) => !nodeIds.has(node.id))
          for (const node of extraNodes) nodeIds.add(node.id)
          const edgeIds = new Set(view.edges.map((edge) => edge.id))
          const extraEdges = overlay.edges.filter((edge) => (
            !edgeIds.has(edge.id) && nodeIds.has(edge.source) && nodeIds.has(edge.target)
          ))
          view = {
            ...view,
            nodes: [...view.nodes, ...extraNodes],
            edges: [...view.edges, ...extraEdges],
            meta: {
              ...view.meta,
              counts: {
                ...view.meta.counts,
                nodes: view.nodes.length + extraNodes.length,
                edges: view.edges.length + extraEdges.length,
                totalNodes: Math.max(view.meta.counts?.totalNodes ?? 0, view.nodes.length + extraNodes.length),
                totalEdges: Math.max(view.meta.counts?.totalEdges ?? 0, view.edges.length + extraEdges.length),
              },
            },
          }
        }
        viewRef.current = view
        setViewMeta(view.meta)
        setSelected((current) => (current !== null && view.nodes.some((n) => n.id === current) ? current : null))
        await engine.render(view, opts !== null && typeof opts === 'object' ? { seed: opts.seed ?? null, fixed: opts.fixed ?? null } : {})
        engine.setSelection(selectionRef.current)
        engine.setThumbnails(thumbnailsRef.current)
      }

      const addCardOverlay = (card) => {
        if (card === null || typeof card !== 'object' || typeof card.id !== 'string') return
        const nodes = new Map(cardOverlayRef.current.nodes.map((node) => [node.id, node]))
        const edges = new Map(cardOverlayRef.current.edges.map((edge) => [edge.id, edge]))
        nodes.set(card.id, {
          id: card.id,
          label: card.metadata?.label ?? card.id,
          kind: 'resource',
          card,
          isFocus: true,
        })
        for (const relationship of Array.isArray(card.relationships) ? card.relationships : []) {
          const targetId = relationship?.target?.id
          if (typeof targetId !== 'string' || targetId === '') continue
          if (!nodes.has(targetId)) {
            nodes.set(targetId, {
              id: targetId,
              label: relationship.target?.label ?? targetId,
              kind: 'ghost',
              ghost: true,
            })
          }
          const edgeId = `card:${card.id}:${relationship.predicate}:${targetId}`
          if (!edges.has(edgeId)) {
            edges.set(edgeId, {
              id: edgeId,
              source: card.id,
              target: targetId,
              kind: 'direct',
              predicate: relationship.predicate,
              label: relationship.label ?? relationship.predicate,
            })
          }
        }
        cardOverlayRef.current = { nodes: [...nodes.values()], edges: [...edges.values()] }
        setCardOverlayVersion((value) => value + 1)
        setSelected(card.id)
        setSelection([card.id])
      }

      const addEntityOverlay = (result) => {
        if (result === null || typeof result !== 'object' || typeof result.id !== 'string') return
        const currentView = viewRef.current
        if (currentView !== null && currentView.nodes.some((node) => node.id === result.id)) {
          setSelected(result.id)
          setSelection([result.id])
          return
        }
        const nodes = new Map(cardOverlayRef.current.nodes.map((node) => [node.id, node]))
        nodes.set(result.id, {
          id: result.id,
          label: typeof result.label === 'string' && result.label !== '' ? result.label : result.id,
          kind: result.kind === 'class' ? 'class' : 'resource',
          entity: result.entity ?? null,
          isFocus: true,
        })
        cardOverlayRef.current = {
          nodes: [...nodes.values()],
          edges: [...cardOverlayRef.current.edges],
        }
        setCardOverlayVersion((value) => value + 1)
        setSelected(result.id)
        setSelection([result.id])
      }

      React.useEffect(() => {
        if (!engineReady || !domainReady) return
        void renderRef.current().catch((error) => console.error('dsh-kgv: render failed', error))
      }, [snapshot.kg, snapshot.viewState, snapshot.ontology, engineReady, domainReady])

      React.useEffect(() => {
        if (!engineReady || !domainReady) return
        void renderRef.current().catch((error) => console.error('dsh-kgv: overlay render failed', error))
      }, [cardOverlayVersion, engineReady, domainReady])

      React.useEffect(() => {
        if (plaza === null || plaza === undefined || typeof plaza.shared?.register !== 'function') return
        const source = `kgv:${typeof tabId === 'string' && tabId !== '' ? tabId : 'default'}`
        plaza.shared.register(source, {
          providerId: 'kgv',
          tabId: typeof tabId === 'string' ? tabId : null,
          cards: [],
          entities: sharedEntities,
        })
      }, [plaza, tabId, sharedEntities])

      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const onKeyDown = (event) => {
          if (event.key !== 'Enter' || event.isComposing || event.repeat) return
          if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
          const target = event.target
          if (target instanceof Element
            && target.closest('input, textarea, select, [contenteditable="true"]') !== null) return
          if (event.defaultPrevented) return
          if (plaza === null || plaza === undefined || typeof plaza.search?.open !== 'function') return
          event.preventDefault()
          event.stopPropagation()
          plaza.search.open({
            onSelect: (result) => {
              if (result === null || result === undefined) return
              if (result.kind === 'card') {
                addCardOverlay(result.card)
                return
              }
              addEntityOverlay(result)
            },
          })
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [plaza])

      // Sync the multi-selection to the engine (highlight + relationship labels).
      React.useEffect(() => {
        const engine = engineRef.current
        if (engine !== null) engine.setSelection(selection)
      }, [selection])

      // Re-render on theme flip so concrete colors match the active background.
      React.useEffect(() => {
        if (typeof window.MutationObserver !== 'function' || !document.body) return
        const observer = new window.MutationObserver(() => {
          void renderRef.current().catch(() => {})
        })
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
        return () => observer.disconnect()
      }, [])

      const nodeById = React.useMemo(() => {
        const view = viewRef.current
        const map = new Map()
        if (view !== null) for (const n of view.nodes) map.set(n.id, n)
        return map
      }, [viewMeta])

      const clickRef = React.useRef(null)
      clickRef.current = (id, opts = {}) => {
        if (id === null || id === undefined) { setSelected(null); return }
        if (opts.additive) {
          // Shift/Ctrl+click: toggle the node in the multi-selection.
          setSelection((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
          return
        }
        setSelection([])
        setSelected(id)
      }

      const dblClickRef = React.useRef(null)
      dblClickRef.current = (id) => {
        if (id === null || id === undefined) return
        const domain = domainRef.current
        const snap = store.getSnapshot()
        if (domain === null || snap.kg === null || snap.ontology === null) return
        const node = nodeById.get(id)

        // Double-click an aggregated cluster/group → expand its members in
        // place, preserving the rest of the layout via position seeding.
        if (node !== undefined && node.kind === 'cluster') {
          const view = viewRef.current
          if (view !== null) {
            const expanded = domain.slicing.expandSlice(snap.kg, snap.ontology, view, node, { maxNodes: MAX_RENDER_NODES })
            const engine = engineRef.current
            const positions = engine !== null && typeof engine.getNodePositions === 'function' ? engine.getNodePositions() : new Map()
            const seed = new Map(positions)
            const anchor = seed.get(node.id) ?? null
            let k = 0
            for (const n of expanded.nodes) {
              if (seed.has(n.id)) continue
              if (anchor !== null) {
                const angle = (k / Math.max(1, expanded.nodes.length)) * Math.PI * 2
                const radius = 40 + (k % 5) * 40
                seed.set(n.id, { x: anchor.x + Math.cos(angle) * radius, y: anchor.y + Math.sin(angle) * radius })
              }
              k += 1
            }
            const fixed = new Set(positions.keys())
            viewRef.current = expanded
            setViewMeta(expanded.meta)
            setSelected((current) => (expanded.nodes.some((n) => n.id === current) ? current : null))
            void renderRef.current({ view: expanded, seed, fixed }).catch((error) => console.error('dsh-kgv: expand failed', error))
          }
          setSelection([])
          return
        }

        // Double-click = drill down to the node's next level of detail.
        if (node !== undefined) {
          const next = domain.semantic.advanceFocus(snap.kg, snap.ontology, snap.viewState, node)
          store.setViewState(next)
          persistViewState(next)
        }
        setSelected(id)
        setSelection([])
      }

      const stageRef = React.useRef(null)
      stageRef.current = () => { setSelected(null); setSelection([]) }

      const setNodeThumbnail = async (nodeId, src, offsetX, offsetY) => {
        setThumbError(null)
        try {
          // An empty directory is fine: the host resolves its default
          // (~/.dsh/thumbnails), creates it, and returns the directory it
          // actually used, which we persist so the field reflects it.
          const dir = typeof data.thumbnailDir === 'string' ? data.thumbnailDir.trim() : ''
          const dataUrl = typeof src === 'string' && src.startsWith('data:') ? src : await urlToDataUrl(src)
          const response = await fetch('/api/kgv-thumbnails/thumbnail', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ dir, nodeId, dataUrl }),
          })
          if (!response.ok) {
            const body = await response.json().catch(() => ({}))
            throw new Error(body.error || `HTTP ${response.status}`)
          }
          const result = await response.json()
          if (typeof result.url !== 'string' || result.url === '') throw new Error('thumbnail cache returned no URL')
          const next = {
            ...data,
            nodeThumbnails: { ...(data.nodeThumbnails ?? {}), [nodeId]: { src: result.url, offsetX: Number(offsetX) || 0, offsetY: Number(offsetY) || 0 } },
          }
          // Reflect the directory the host actually used back into the record
          // so it appears in the editor's "Thumbnails directory" field.
          if (typeof result.dir === 'string' && result.dir !== '') next.thumbnailDir = result.dir
          onChange(next)
        } catch (error) {
          setThumbError(error instanceof Error ? error.message : String(error))
        }
      }
      const updateThumbnailOffsets = (nodeId, src, offsetX, offsetY) => {
        onChange({ ...data, nodeThumbnails: { ...(data.nodeThumbnails ?? {}), [nodeId]: { src, offsetX: Number(offsetX) || 0, offsetY: Number(offsetY) || 0 } } })
      }
      const removeNodeThumbnail = (nodeId) => {
        onChange({ ...data, nodeThumbnails: { ...(data.nodeThumbnails ?? {}), [nodeId]: undefined } })
      }
      const onThumbFile = (nodeId, event) => {
        const file = event.target.files && event.target.files[0]
        if (!file) return
        const cur = thumbnails[nodeId] ?? { src: '', offsetX: 0, offsetY: 0 }
        readLocalImage(file)
          .then((dataUrl) => setNodeThumbnail(nodeId, dataUrl, cur.offsetX, cur.offsetY))
          .catch(() => setThumbError('Could not read the selected image.'))
        event.target.value = ''
      }
      const onThumbUrl = (nodeId) => {
        const url = (thumbUrl ?? '').trim()
        if (url === '') return
        const cur = thumbnails[nodeId] ?? { src: '', offsetX: 0, offsetY: 0 }
        void setNodeThumbnail(nodeId, url, cur.offsetX, cur.offsetY)
      }

      const goUp = () => {
        setSelection([])
        const domain = domainRef.current
        const snap = store.getSnapshot()
        // In slice mode the back button clears the active slice.
        if (snap.viewState.slice !== null && snap.viewState.slice !== undefined) {
          const next = { ...snap.viewState, slice: null }
          store.setViewState(next)
          persistViewState(next)
          return
        }
        if (domain !== null && snap.kg !== null && snap.ontology !== null) {
          const next = domain.semantic.goUp(snap.kg, snap.ontology, snap.viewState)
          store.setViewState(next)
          persistViewState(next)
        }
      }

      const goTo = (crumb) => {
        setSelection([])
        const snap = store.getSnapshot()
        // Clicking the Overview crumb in slice mode clears the slice.
        if (crumb.level === 'overview' && snap.viewState.slice !== null && snap.viewState.slice !== undefined) {
          const next = { ...snap.viewState, slice: null }
          store.setViewState(next)
          persistViewState(next)
          return
        }
        const next = { ...snap.viewState, level: crumb.level, focusId: crumb.id, maxHops: DEFAULT_HOPS, slice: null }
        store.setViewState(next)
        persistViewState(next)
      }

      const kg = snapshot.kg
      const ontology = snapshot.ontology
      const meta = viewMeta

      const crumbs = meta?.breadcrumb ?? [{ id: null, label: en.overview, level: 'overview' }]
      const selectedNode = selected !== null ? (nodeById.get(selected) ?? null) : null
      const selectedKgNode = selected !== null && kg !== null ? kg.nodes.find((n) => n.id === selected) : null
      const selectedOverlayNode = selected !== null
        ? (cardOverlayRef.current.nodes.find((node) => node.id === selected) ?? null)
        : null
      const selectedCard = selectedOverlayNode?.card ?? null
      const selectedSharedEntity = selectedOverlayNode?.entity ?? null
      const selectedCardMetadata = selectedCard === null
        ? []
        : Object.entries(selectedCard.metadata ?? {}).filter(([key, value]) => (
            key !== 'hash'
            && key !== 'createdAt'
            && key !== 'updatedAt'
            && key !== 'schemaVersion'
            && key !== 'externalIds'
            && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')))
      const selectedThumb = selected !== null ? (thumbnails[selected] ?? null) : null
      const relationships = selection.length >= 2 && domainRef.current !== null && kg !== null && ontology !== null
        ? domainRef.current.semantic.relationshipsBetween(kg, ontology, selection)
        : null

      const palette = {
        class: nodeColors.class,
        resource: nodeColors.resource,
        blank: nodeColors.blank,
        ghost: nodeColors.ghost,
        cluster: nodeColors.cluster,
      }

      // Derived detail for the selected node: namespace/prefix info and any
      // `owl:sameAs` identity links where it is the subject.
      const domain = domainRef.current
      const iriInfo = selectedNode !== null && domain !== null && typeof domain.rdf.iriParts === 'function'
        ? domain.rdf.iriParts(selectedNode.id)
        : null
      const sameAsTargets = selected !== null && kg !== null && domain !== null
        ? (kg.edges ?? []).filter((e) => e.source === selected && e.predicate === domain.rdf.OWL_SAMEAS).map((e) => e.target)
        : []
      const kindColor = palette[selectedNode !== null ? selectedNode.kind : 'resource'] ?? palette.resource

      return h('div', { className: 'dsw-kgv-canvas' },
        styles,
        h('div', { ref: hostRef, className: 'dsw-kgv-canvas-frame' }),
        snapshot.status === 'loading' ? h('div', { className: 'dsw-kgv-state' }, en.loading) : null,
        snapshot.status === 'error'
          ? h('div', { className: 'dsw-kgv-state' }, `${en.loadError}: ${snapshot.error}`)
          : null,
        snapshot.status === 'ready' && kg !== null && kg.stats && kg.stats.nodeCount === 0
          ? h('div', { className: 'dsw-kgv-state' }, en.empty)
          : null,
        snapshot.status === 'ready' && meta !== null && meta.counts && meta.counts.nodes > 0
          ? h('div', { className: 'dsw-kgv-topbar' },
              crumbs.length > 1
                ? h('button', { type: 'button', className: 'dsw-kgv-back', onClick: goUp, title: en.back }, '←')
                : null,
              h('div', { className: 'dsw-kgv-breadcrumb' },
                crumbs.map((crumb, i) => [
                  i > 0 ? h('span', { className: 'dsw-kgv-crumb-sep', key: `sep${i}` }, '›') : null,
                  h('button', {
                    type: 'button', key: `crumb${i}`,
                    className: `dsw-kgv-crumb${i === crumbs.length - 1 ? ' dsw-kgv-crumb-active' : ''}`,
                    onClick: () => goTo(crumb),
                  }, crumb.label),
                ])),
              iriInfo !== null && iriInfo.namespace !== ''
                ? h('div', { className: 'dsw-kgv-namespace', title: iriInfo.iri },
                    h('span', { className: 'dsw-kgv-ns-key' }, `${en.namespacePrefix}:`),
                    h('code', { className: 'dsw-kgv-ns-prefix' }, iriInfo.prefix ?? '—'),
                    h('span', { className: 'dsw-kgv-ns-sep' }, '·'),
                    h('code', { className: 'dsw-kgv-ns-uri' }, iriInfo.namespace))
                : null)
          : null,
        snapshot.status === 'ready' && meta !== null && meta.counts
          ? h('div', { className: 'dsw-kgv-badge' },
              `${en.nodesEdges(meta.counts.nodes, meta.counts.edges)}${en.showing(meta.counts.nodes, meta.counts.totalNodes)}${selection.length > 0 ? ` · ${en.selectedCount(selection.length)}` : ''}`)
          : null,
        snapshot.status === 'ready' && meta !== null && meta.counts && meta.counts.nodes > 0
          ? h('div', { className: 'dsw-kgv-legend' },
              h('span', { className: 'dsw-kgv-legend-item' }, h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.class } }), en.legendClass),
              h('span', { className: 'dsw-kgv-legend-item' }, h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.resource } }), en.legendResource),
              h('span', { className: 'dsw-kgv-legend-item' }, h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.blank } }), en.legendBlank),
              h('span', { className: 'dsw-kgv-legend-item' }, h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.ghost } }), en.legendGhost),
              h('span', { className: 'dsw-kgv-legend-item' }, h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.cluster } }), en.legendCluster))
          : null,
        selection.length >= 2 && relationships !== null
          ? h('div', { className: 'dsw-kgv-relations' },
              h('div', { className: 'dsw-kgv-relations-title' }, `${en.relationshipsLabel} (${relationships.total})`),
              relationships.pairs.map((pair) => {
                const labelA = ontologyLabel(ontology, pair.a)
                const labelB = ontologyLabel(ontology, pair.b)
                const forward = pair.relations.some((rel) => rel.source === pair.a)
                const backward = pair.relations.some((rel) => rel.source === pair.b)
                const headArrow = forward && backward ? '↔' : (backward ? '←' : '→')
                return h('div', { className: 'dsw-kgv-relations-pair', key: `${pair.a}\u0000${pair.b}` },
                  h('div', { className: 'dsw-kgv-relations-head' }, `${labelA} ${headArrow} ${labelB}`),
                  pair.relations.map((rel, i) => {
                    const pointsRight = rel.source === pair.a
                    return h('div', { className: 'dsw-kgv-relations-line', key: i },
                      pointsRight ? `${rel.label} →` : `← ${rel.label}`)
                  }))
              }),
              h('button', { type: 'button', className: 'dsw-kgv-relations-clear', onClick: () => setSelection([]) }, en.clearSelection),
              h('div', { className: 'dsw-kgv-selected-hint' }, en.selectionHint))
          : selectedNode !== null
            ? h('div', { className: 'dsw-kgv-selected' },
                h('div', { className: 'dsw-kgv-selected-head' },
                  h('span', { className: 'dsw-kgv-selected-dot', style: { background: kindColor } }),
                  h('div', { className: 'dsw-kgv-selected-title-wrap' },
                    h('div', { className: 'dsw-kgv-selected-title' }, selectedNode.label || selectedNode.id),
                    h('span', { className: 'dsw-kgv-selected-kind-chip' }, kindText(selectedNode.kind)))),
                ontology !== null && selectedKgNode !== null && ontology.classOf.has(selectedKgNode.id)
                  ? h('div', { className: 'dsw-kgv-selected-meta' },
                      h('div', { className: 'dsw-kgv-meta-row' },
                        h('span', { className: 'dsw-kgv-meta-key' }, en.typeLabel),
                        h('span', { className: 'dsw-kgv-meta-val' }, ontologyLabel(ontology, ontology.classOf.get(selectedKgNode.id)))))
                  : null,
                sameAsTargets.length > 0
                  ? h('div', { className: 'dsw-kgv-selected-section dsw-kgv-sameas' },
                      h('div', { className: 'dsw-kgv-selected-section-title' }, en.sameAsLabel),
                      sameAsTargets.map((target, i) =>
                        h('div', { className: 'dsw-kgv-sameas-row', key: `sameAs${i}` },
                          h('span', { className: 'dsw-kgv-sameas-arrow' }, '→'),
                          h('div', { className: 'dsw-kgv-sameas-body' },
                            h('a', {
                              className: 'dsw-kgv-sameas-value',
                              href: isExternalIri(target) ? target : undefined,
                              target: '_blank', rel: 'noreferrer', title: target,
                            }, prettifyIri(domain, target)),
                            h('span', { className: 'dsw-kgv-sameas-iri' }, target)))))
                  : null,
                selectedCard !== null
                  ? h('div', { className: 'dsw-kgv-selected-section' },
                      h('div', { className: 'dsw-kgv-selected-section-title' }, en.cardLabel),
                      h('div', { className: 'dsw-kgv-prop' },
                        h('div', { className: 'dsw-kgv-prop-name' }, en.cardIdLabel),
                        h('div', { className: 'dsw-kgv-prop-value' }, selectedCard.id)),
                      selectedCardMetadata.map(([key, value]) =>
                        h('div', { className: 'dsw-kgv-prop', key: `cardmeta:${key}` },
                          h('div', { className: 'dsw-kgv-prop-name' }, key),
                          h('div', { className: 'dsw-kgv-prop-value' }, String(value)))),
                      h('div', { className: 'dsw-kgv-selected-section-title' }, en.relationshipsLabel),
                      (selectedCard.relationships ?? []).length > 0
                        ? selectedCard.relationships.map((relationship, i) =>
                            h('div', { className: 'dsw-kgv-prop', key: `cardrel:${i}` },
                              h('div', { className: 'dsw-kgv-prop-name' }, relationship.predicate),
                              h('div', { className: 'dsw-kgv-prop-value' },
                                `${relationship.target.kind}:${relationship.target.label ?? relationship.target.id}`)))
                        : h('div', { className: 'dsw-kgv-hint' }, en.cardNoRelationships))
                  : null,
                selectedSharedEntity !== null
                  && Array.isArray(selectedSharedEntity.props)
                  && selectedSharedEntity.props.length > 0
                  ? h('div', { className: 'dsw-kgv-selected-section' },
                      h('div', { className: 'dsw-kgv-selected-section-title' }, en.propsLabel),
                      selectedSharedEntity.props.slice(0, 8).map((prop, i) =>
                        h('div', { className: 'dsw-kgv-prop', key: `sharedprop:${i}` },
                          h('div', { className: 'dsw-kgv-prop-name' }, prop.label),
                          h('div', { className: 'dsw-kgv-prop-value' }, prop.value))))
                  : null,
                selectedKgNode !== null && (selectedKgNode.props ?? []).length > 0
                  ? h('div', { className: 'dsw-kgv-selected-section' },
                      h('div', { className: 'dsw-kgv-selected-section-title' }, en.propsLabel),
                      (selectedKgNode.props ?? []).slice(0, 8).map((prop, i) =>
                        h('div', { className: 'dsw-kgv-prop', key: `prop${i}` },
                          h('div', { className: 'dsw-kgv-prop-name' }, prop.label),
                          h('div', { className: 'dsw-kgv-prop-value' }, prop.value))))
                  : null,
                h('div', { className: 'dsw-kgv-selected-section' },
                  h('div', { className: 'dsw-kgv-selected-section-title' }, en.thumbnailLabel),
                  selectedThumb !== null
                    ? h('div', null,
                        h('div', { className: 'dsw-kgv-thumb-row' },
                          h('img', { className: 'dsw-kgv-thumb-preview', src: selectedThumb.src, alt: '' }),
                          h('button', { type: 'button', className: 'dsw-kgv-thumb-btn', onClick: () => removeNodeThumbnail(selected) }, en.thumbnailRemove)),
                        h('div', { className: 'dsw-kgv-thumb-offsets' },
                          h('label', null,
                            h('span', { className: 'dsw-kgv-label' }, en.thumbnailOffsetX),
                            h('input', { type: 'number', value: selectedThumb.offsetX ?? 0, onChange: (event) => updateThumbnailOffsets(selected, selectedThumb.src, event.target.value, selectedThumb.offsetY) })),
                          h('label', null,
                            h('span', { className: 'dsw-kgv-label' }, en.thumbnailOffsetY),
                            h('input', { type: 'number', value: selectedThumb.offsetY ?? 0, onChange: (event) => updateThumbnailOffsets(selected, selectedThumb.src, selectedThumb.offsetX, event.target.value) }))))
                    : null,
                  h('div', { className: 'dsw-kgv-thumb-row' },
                    h('label', { className: 'dsw-kgv-thumb-btn', style: { cursor: 'pointer' } },
                      en.thumbnailUpload,
                      h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onChange: (event) => onThumbFile(selected, event) })),
                    h('input', { className: 'dsw-kgv-thumb-input', value: thumbUrl, placeholder: 'https://…/image.png', onChange: (event) => setThumbUrl(event.target.value) }),
                    h('button', { type: 'button', className: 'dsw-kgv-thumb-btn', onClick: () => onThumbUrl(selected) }, en.thumbnailSetUrl)),
                  thumbError !== null
                    ? h('div', { className: 'dsw-kgv-hint dsw-kgv-hint-error' }, thumbError)
                    : null),
                h('div', { className: 'dsw-kgv-selected-hint' }, en.selectedHint))
            : null,
      )
    }

    function kindText(kind) {
      if (kind === 'class') return en.legendClass
      if (kind === 'blank') return en.legendBlank
      if (kind === 'ghost') return en.legendGhost
      return en.legendResource
    }

    function hasSource(data) {
      return (typeof data.url === 'string' && data.url.trim() !== '') || (typeof data.inline === 'string' && data.inline.trim() !== '')
    }

    function resolveSource(data, domain) {
      if (typeof data.inline === 'string' && data.inline.trim() !== '') {
        return { kind: 'text', text: data.inline, format: data.format ?? 'auto', baseIRI: data.baseIRI }
      }
      const url = (typeof data.url === 'string' && data.url.trim() !== '') ? data.url.trim() : domain.rdf.DEFAULT_RDF_URL
      return { kind: 'url', url, format: data.format ?? 'auto', serverLoad: data.serverLoad === true, limit: data.serverLimit }
    }

    function persistSummary(data, source, snapshot, domain) {
      const kg = snapshot.kg ?? null
      const ontology = snapshot.ontology ?? null
      const summary = {}
      if (source.kind === 'url') summary.url = source.url
      else { summary.url = ''; summary.inline = source.text; summary.baseIRI = source.baseIRI }
      summary.format = source.format ?? 'auto'
      if (kg !== null) {
        summary.stats = kg.stats
        summary.entities = kg.entities
        summary.relations = kg.relations
      }
      if (ontology !== null) summary.ontology = domain.semantic.ontologySummary(ontology)
      summary.loadedAt = Date.now()
      return { ...data, ...summary }
    }

    // ---------------------------------------------------------------------
    // Persistent terminal shell + file explorer
    // ---------------------------------------------------------------------
    const EXPLORER_CWD_KEY = 'dsh-kgv.explorerCwd'
    const EXPLORER_MAX_ENTRIES = 2000

    let shellSession = null
    let shellHandle = null
    let shellIterator = null
    let shellInfoId = null
    let shellSeq = 0
    let shellQueue = Promise.resolve()

    function readExplorerCwd() {
      try {
        const value = window.localStorage.getItem(EXPLORER_CWD_KEY)
        return typeof value === 'string' && value.startsWith('/') ? value : null
      } catch { return null }
    }

    function writeExplorerCwd(path) {
      try { if (typeof path === 'string' && path !== '') window.localStorage.setItem(EXPLORER_CWD_KEY, path) } catch { /* noop */ }
    }

    function shellQuote(value) {
      return "'" + String(value).replace(/'/g, "'\\''") + "'"
    }

    /** Remove terminal color/control sequences before showing shell output. */
    function stripAnsi(value) {
      return String(value ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    }

    function globEscape(value) {
      return String(value ?? '').replace(/[\\*?[\]]/g, '\\$&')
    }

    function shellGenId() {
      return 'kgv-shell-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    }

    function readShellOutput(iterator, marker, timeoutMs) {
      return new Promise((resolve, reject) => {
        let buffer = ''
        let settled = false
        let timer
        const settle = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value) }
        timer = setTimeout(() => { settle(reject, new Error('shell timed out')) }, timeoutMs)
        ;(async () => {
          try {
            for (;;) {
              const { value, done } = await iterator.next()
              if (done) { settle(resolve, buffer); return }
              if (settled) return
              if (value != null && value.type === 'output' && typeof value.data === 'string') {
                buffer += value.data
                if (buffer.indexOf(marker) >= 0) { settle(resolve, buffer); return }
              }
            }
          } catch (error) { settle(reject, error) }
        })()
      })
    }

    async function ensureShell(sessionId) {
      if (shellIterator != null && shellSession === sessionId) return shellIterator
      await closeShell()
      const created = await remote.terminal.create(sessionId, { id: shellGenId(), cols: 120, rows: 30 }, undefined)
      if (!created.ok) throw new Error((created.error && created.error.message) || 'could not start shell')
      if (created.value.state !== 'running') throw new Error(created.value.error || 'shell failed to start')
      shellSession = sessionId
      shellInfoId = created.value.id
      shellHandle = remote.terminal.attach(sessionId, created.value.id, undefined)
      shellIterator = shellHandle[Symbol.asyncIterator]()
      shellSeq = 0
      return shellIterator
    }

    async function closeShell() {
      if (shellHandle == null) return
      try { await remote.terminal.close(shellSession, shellInfoId) } catch { /* noop */ }
      if (typeof shellHandle.dispose === 'function') { try { shellHandle.dispose() } catch { /* noop */ } }
      shellHandle = null; shellIterator = null; shellSession = null; shellInfoId = null
    }

    function runShell(sessionId, command) {
      const run = shellQueue.then(async () => {
        const iterator = await ensureShell(sessionId)
        // Split the start/end markers across printfs so the shell's input echo
        // never contains a whole marker contiguously.
        const s = 'S' + Math.random().toString(36).slice(2)
        const e = 'E' + Math.random().toString(36).slice(2)
        const hs = Math.ceil(s.length / 2)
        const he = Math.ceil(e.length / 2)
        const full = 'printf "' + s.slice(0, hs) + '" ; printf "' + s.slice(hs) + '" ; '
          + command + ' ; printf "' + e.slice(0, he) + '" ; printf "' + e.slice(he) + '"\n'
        shellHandle.send({ type: 'write', sequence: ++shellSeq, data: full })
        const output = await readShellOutput(iterator, e, 15000)
        const si = output.indexOf(s)
        const ei = output.indexOf(e, si >= 0 ? si : 0)
        if (si < 0 || ei < 0) return ''
        return stripAnsi(output.slice(si + s.length, ei))
      })
      shellQueue = run.catch(() => {})
      return run
    }

    /**
     * Modal file explorer over the Host filesystem. It uses the Session's
     * terminal (the same mechanism as Plaza's Open picker) so any readable
     * directory can be browsed, not just the workspace. Directories are
     * navigable, the path can be typed, files can be searched recursively under
     * the current directory, and a picked file is returned as an absolute path.
     */
    function RdfFileExplorer({ sessionId, initialPath, onPick, onClose }) {
      const [cwd, setCwd] = React.useState(null)
      const [pathDraft, setPathDraft] = React.useState('')
      const [homePath, setHomePath] = React.useState(null)
      const [listing, setListing] = React.useState({ status: 'loading', entries: [], truncated: false, error: null })
      const [query, setQuery] = React.useState('')
      const [searchResult, setSearchResult] = React.useState({ status: 'idle', matches: [], truncated: false, error: null })
      const [showHidden, setShowHidden] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [pickError, setPickError] = React.useState(null)
      const searchRef = React.useRef(null)
      const sessionReady = sessionId !== null && sessionId !== undefined
      const terminal = remote !== null && remote !== undefined ? remote.terminal : null
      const canShell = sessionReady && terminal !== null && terminal !== undefined
        && typeof terminal.create === 'function' && typeof terminal.attach === 'function'
      const term = query.trim()

      React.useEffect(() => {
        if (searchRef.current !== null) {
          try { searchRef.current.focus() } catch { /* noop */ }
        }
      }, [])

      React.useEffect(() => {
        if (cwd != null) setPathDraft(cwd)
      }, [cwd])

      // Resolve the home directory and choose the initial folder: the last
      // visited folder when it still exists, otherwise home.
      React.useEffect(() => {
        if (!canShell) {
          setListing({ status: 'error', entries: [], truncated: false, error: !sessionReady ? en.explorerNoSession : en.explorerUnavailable })
          return undefined
        }
        let cancelled = false
        ;(async () => {
          try {
            const home = (await runShell(sessionId, 'echo "$HOME"')).trim() || '/'
            if (cancelled) return
            setHomePath(home)
            const saved = readExplorerCwd()
            const start = typeof initialPath === 'string' && initialPath.startsWith('/')
              ? initialPath
              : (saved !== null ? saved : home)
            setCwd(start)
          } catch (error) {
            if (!cancelled) setListing({ status: 'error', entries: [], error: error instanceof Error ? error.message : String(error) })
          }
        })()
        return () => { cancelled = true }
      }, [sessionId, sessionReady, canShell])

      React.useEffect(() => {
        if (cwd == null || !canShell) return undefined
        let cancelled = false
        setListing({ status: 'loading', entries: [], truncated: false, error: null })
        runShell(sessionId, 'command ls -1p --color=never -- ' + shellQuote(cwd))
          .then((out) => {
            if (cancelled) return
            const dirs = []
            const files = []
            for (const raw of out.split('\n')) {
              const line = raw.trim()
              if (line === '' || line === '.' || line === '..') continue
              if (line.endsWith('/')) {
                const name = line.slice(0, -1)
                if (name !== '') dirs.push({ name, path: joinPath(cwd, name), type: 'directory' })
              } else {
                files.push({ name: line, path: joinPath(cwd, line), type: 'file' })
              }
            }
            dirs.sort((a, b) => a.name.localeCompare(b.name))
            files.sort((a, b) => a.name.localeCompare(b.name))
            const entries = [...dirs, ...files]
            const truncated = entries.length > EXPLORER_MAX_ENTRIES
            setListing({ status: 'ready', entries: truncated ? entries.slice(0, EXPLORER_MAX_ENTRIES) : entries, truncated, error: null })
            writeExplorerCwd(cwd)
          })
          .catch((error) => {
            if (cancelled) return
            // A remembered directory may have vanished or be unreadable:
            // recover to home, then to the filesystem root.
            if (homePath != null && cwd !== homePath) { setCwd(homePath); return }
            if (cwd !== '/' && homePath != null) { setCwd('/'); return }
            setListing({ status: 'error', entries: [], truncated: false, error: error instanceof Error ? error.message : String(error) })
          })
        return () => { cancelled = true }
      }, [sessionId, cwd, homePath, canShell])

      React.useEffect(() => {
        if (term === '') {
          setSearchResult({ status: 'idle', matches: [], truncated: false, error: null })
          return undefined
        }
        if (cwd == null || !canShell) {
          setSearchResult({ status: 'error', matches: [], truncated: false, error: !sessionReady ? en.explorerNoSession : en.explorerUnavailable })
          return undefined
        }
        let cancelled = false
        setSearchResult({ status: 'loading', matches: [], truncated: false, error: null })
        const timer = setTimeout(() => {
          const pattern = '*' + globEscape(term) + '*'
          const pruneNames = showHidden
            ? '-name .git -o -name node_modules -o -name .venv -o -name .cache -o -name __pycache__ -o -name models'
            : "-name '.*' -o -name node_modules -o -name .venv -o -name .cache -o -name __pycache__ -o -name models"
          const command = 'timeout 12s find ' + shellQuote(cwd)
            + ' -maxdepth 8 \\( -type d \\( ' + pruneNames + ' \\) -prune \\)'
            + ' -o -type f -iname ' + shellQuote(pattern) + ' -print 2>/dev/null'
            + ' | sort'
            + ' | head -n 200'
          runShell(sessionId, command)
            .then((out) => {
              if (cancelled) return
              const matches = out.split('\n')
                .map((line) => line.trim())
                .filter((path) => path !== '')
                .map((path) => ({ path, name: basename(path) }))
              setSearchResult({ status: 'ready', matches, truncated: matches.length >= 200, error: null })
            })
            .catch((error) => {
              if (cancelled) return
              setSearchResult({ status: 'error', matches: [], truncated: false, error: error instanceof Error ? error.message : String(error) })
            })
        }, 250)
        return () => { cancelled = true; clearTimeout(timer) }
      }, [sessionId, cwd, term, showHidden, sessionReady, canShell])

      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      const choose = async (entry) => {
        if (entry.type !== 'file' || busy) return
        setBusy(true)
        setPickError(null)
        try {
          await onPick(entry)
          onClose()
        } catch (error) {
          setPickError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }

      const goTo = (value) => {
        const raw = String(value ?? '').trim()
        if (raw === '') return
        let next = raw
        if (next === '~') next = homePath ?? '~'
        else if (next.startsWith('~/')) next = homePath != null ? homePath + next.slice(1) : next
        else if (!next.startsWith('/')) next = joinPath(cwd ?? homePath ?? '/', next)
        next = next.replace(/\/+$/, '') || '/'
        setPickError(null)
        setQuery('')
        setCwd(next)
      }

      const goUp = () => { if (cwd != null) goTo(parentPath(cwd)) }
      const goHome = () => { if (homePath != null) goTo(homePath) }

      const submitPath = (event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        goTo(pathDraft)
      }

      const visibleEntries = listing.entries.filter((entry) => showHidden || !String(entry.name).startsWith('.'))

      let body
      if (term !== '') {
        if (searchResult.status === 'loading' || searchResult.status === 'idle') {
          body = h('div', { className: 'dsw-kgv-explorer-note' }, en.explorerLoading)
        } else if (searchResult.status === 'error') {
          body = h('div', { className: 'dsw-kgv-explorer-note dsw-kgv-explorer-note-error' }, `${en.explorerSearchError}: ${searchResult.error}`)
        } else {
          const matches = searchResult.matches
          body = h('div', null,
            h('div', { className: 'dsw-kgv-explorer-note' },
              `${en.explorerSearchResults(matches.length)}${searchResult.truncated ? ` · ${en.explorerTruncated}` : ''}`),
            matches.length === 0
              ? h('div', { className: 'dsw-kgv-explorer-note' }, en.explorerSearchEmpty)
              : matches.map((match) => h('button', {
                  type: 'button', key: match.path, className: 'dsw-kgv-explorer-row',
                  title: match.path, disabled: busy,
                  onClick: () => { void choose({ path: match.path, name: match.name, type: 'file' }) },
                },
                  h('span', { className: 'dsw-kgv-explorer-row-kind' }, '·'),
                  h('span', { className: 'dsw-kgv-explorer-row-name' }, match.name),
                  h('span', { className: 'dsw-kgv-explorer-row-path' }, match.path))))
        }
      } else if (cwd == null || listing.status === 'loading') {
        body = h('div', { className: 'dsw-kgv-explorer-note' }, en.explorerLoading)
      } else if (listing.status === 'error') {
        body = h('div', { className: 'dsw-kgv-explorer-note dsw-kgv-explorer-note-error' }, `${en.explorerError}: ${listing.error}`)
      } else {
        body = h('div', null,
          listing.truncated ? h('div', { className: 'dsw-kgv-explorer-note' }, en.explorerListingTruncated) : null,
          visibleEntries.length === 0 ? h('div', { className: 'dsw-kgv-explorer-note' }, en.explorerEmpty) : null,
          visibleEntries.map((entry) => {
            const isDir = entry.type === 'directory'
            return h('button', {
              type: 'button', key: `${entry.type}:${entry.path}`, className: 'dsw-kgv-explorer-row',
              title: entry.path, disabled: busy,
              onClick: () => {
                if (isDir) { goTo(entry.path); return }
                void choose({ path: entry.path, name: entry.name, type: 'file' })
              },
            },
              h('span', { className: 'dsw-kgv-explorer-row-kind' }, isDir ? '▸' : '·'),
              h('span', { className: 'dsw-kgv-explorer-row-name' }, entry.name))
          }))
      }

      const dialog = h('div', {
        className: 'dsw-kgv-modal-backdrop',
        onPointerDown: (event) => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', {
          className: 'dsw-kgv-explorer', role: 'dialog', 'aria-modal': 'true', 'aria-label': en.explorerTitle,
        },
          h('div', { className: 'dsw-kgv-explorer-head' },
            h('div', { className: 'dsw-kgv-explorer-title' }, en.explorerTitle),
            h('button', {
              type: 'button', className: 'dsw-kgv-explorer-close',
              title: en.explorerClose, 'aria-label': en.explorerClose, onClick: onClose,
            }, '×')),
          h('div', { className: 'dsw-kgv-explorer-search' },
            h('input', {
              ref: searchRef, type: 'search', className: 'dsw-kgv-input',
              value: query, placeholder: en.explorerSearchPlaceholder,
              'aria-label': en.explorerSearchPlaceholder, spellCheck: false,
              onChange: (event) => setQuery(event.target.value),
            })),
          h('div', { className: 'dsw-kgv-explorer-toolbar' },
            h('button', {
              type: 'button', className: 'dsw-kgv-explorer-navbtn',
              title: en.explorerUp, 'aria-label': en.explorerUp,
              disabled: cwd == null || cwd === '/', onClick: goUp,
            }, '↑'),
            h('button', {
              type: 'button', className: 'dsw-kgv-explorer-navbtn',
              title: en.explorerHome, 'aria-label': en.explorerHome,
              disabled: homePath == null, onClick: goHome,
            }, '⌂'),
            h('input', {
              type: 'text', className: 'dsw-kgv-input dsw-kgv-explorer-pathfield',
              value: pathDraft, placeholder: en.explorerPathPlaceholder,
              'aria-label': en.explorerPathPlaceholder, spellCheck: false,
              onChange: (event) => setPathDraft(event.target.value),
              onKeyDown: submitPath,
            }),
            h('button', {
              type: 'button', className: 'dsw-kgv-explorer-navbtn',
              title: en.explorerGo, 'aria-label': en.explorerGo,
              onClick: () => goTo(pathDraft),
            }, en.explorerGo),
            h('label', { className: 'dsw-kgv-explorer-hidden', title: en.explorerShowHidden },
              h('input', {
                type: 'checkbox', checked: showHidden,
                onChange: (event) => setShowHidden(event.target.checked),
              }),
              en.explorerShowHidden)),
          busy ? h('div', { className: 'dsw-kgv-explorer-note' }, en.loadingAction) : null,
          pickError !== null
            ? h('div', { className: 'dsw-kgv-explorer-note dsw-kgv-explorer-note-error' }, pickError)
            : null,
          h('div', { className: 'dsw-kgv-explorer-list' }, body),
          h('div', { className: 'dsw-kgv-explorer-footer' }, en.explorerFileHint)),
      )
      return typeof document !== 'undefined' && typeof ReactDOM.createPortal === 'function'
        ? ReactDOM.createPortal(dialog, document.body)
        : dialog
    }

    // ---------------------------------------------------------------------
    // Editor
    // ---------------------------------------------------------------------
    function KnowledgeGraphEditor({ record, status, onChange, plaza, providerId, sessionId }) {
      const store = getStore(providerId)
      const snapshot = useStore(store)

      const data = record ?? {}
      // The RDF data field mirrors the persisted source; a draft covers typing
      // and a just-picked file until the load commits. When an in-memory example
      // is loaded the field is left empty so Load reloads that example.
      const persistedSource = (typeof data.url === 'string' && data.url.trim() !== '') ? data.url.trim()
        : (typeof data.fileName === 'string' && data.fileName !== '') ? data.fileName
        : ''
      const inlinePresent = typeof data.inline === 'string' && data.inline.trim() !== ''
      const [sourceDraft, setSourceDraft] = React.useState(null)
      const source = sourceDraft !== null ? sourceDraft
        : (persistedSource !== '' ? persistedSource : (inlinePresent ? '' : DEFAULT_RDF_URL))
      const canBrowse = sessionId !== null && sessionId !== undefined
      const explorerSource = source.trim()
      const explorerInitialPath = explorerSource.startsWith('/')
        ? (explorerSource.endsWith('/') ? explorerSource.replace(/\/+$/, '') || '/' : parentPath(explorerSource))
        : ''
      const [explorerOpen, setExplorerOpen] = React.useState(false)
      // The format selector derives from the persisted record so that
      // re-mounting the editor (e.g. switching tabs away and back) always
      // shows the committed format. A non-null draft covers the interval
      // between changing the selector and pressing Load.
      const persistedFormat = (typeof data.format === 'string' && data.format !== '') ? data.format : 'auto'
      const [formatDraft, setFormatDraft] = React.useState(null)
      const format = formatDraft !== null ? formatDraft : persistedFormat
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [corpora, setCorpora] = React.useState(null)
      const [defaultDir, setDefaultDir] = React.useState('')
      const [paletteFold, setPaletteFold] = React.useState({ node: true, edge: true })
      const [sliceForm, setSliceForm] = React.useState({ strategy: 'semantic', params: { groupBy: 'class', classes: [], predicates: [], namespaces: [], namedGraphs: [] } })

      // Keep the source and format fields in sync when an imported
      // configuration changes the persisted source/format.
      React.useEffect(() => {
        setFormatDraft(null)
        setSourceDraft(null)
      }, [data.url, data.format, data.fileName])

      // Fetch the host's default thumbnail directory (~/.dsh/thumbnails) so the
      // field can show it as a placeholder before anything has been configured.
      React.useEffect(() => {
        let cancelled = false
        fetch('/api/kgv-thumbnails/default-dir')
          .then((res) => (res.ok ? res.json() : null))
          .then((body) => { if (!cancelled && body !== null && typeof body.dir === 'string') setDefaultDir(body.dir) })
          .catch(() => {})
        return () => { cancelled = true }
      }, [])

      const patch = (partial) => onChange({ ...data, ...partial })
      const persistViewState = (next) => onChange({ ...data, viewState: next, viewStateSource: sourceKeyFor(data) })

      const load = (overrideSource) => {
        const value = (overrideSource !== undefined ? overrideSource : source).trim()
        const inline = (typeof data.inline === 'string' && data.inline.trim() !== '') ? data.inline : null
        setError(null)
        setBusy(true)

        const finish = async (source, persistPatch) => {
          try {
            await store.load(source)
            const domain = await loadDomain()
            const snap = store.getSnapshot()
            const sameSource = sourceKey(source) === sourceKeyFor(data)
            patch({
              ...persistPatch,
              ...(sameSource ? {} : { viewState: undefined, viewStateSource: undefined }),
              loadedAt: Date.now(),
              stats: snap.kg?.stats,
              entities: snap.kg?.entities,
              relations: snap.kg?.relations,
              ontology: snap.ontology ? domain.semantic.ontologySummary(snap.ontology) : undefined,
            })
            setSourceDraft(null)
            setFormatDraft(null)
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
          } finally {
            setBusy(false)
          }
        }

        if (/^https?:\/\//i.test(value)) {
          // http(s) URL (browser fetch, or server streaming when enabled).
          finish({ kind: 'url', url: value, format, serverLoad: data.serverLoad === true, limit: data.serverLimit }, { url: value, format, inline: undefined, baseIRI: undefined, fileName: undefined })
        } else if (value !== '') {
          // Local filesystem path: the browser cannot read it, so stream it
          // through the Host parser (same path the server-load checkbox uses).
          finish({ kind: 'url', url: value, format, serverLoad: true, limit: data.serverLimit }, { url: value, format, serverLoad: true, inline: undefined, baseIRI: undefined, fileName: basename(value) })
        } else if (inline !== null) {
          // Reload the in-memory example ontology.
          finish({ kind: 'text', text: inline, baseIRI: data.baseIRI, format }, { url: '', format, inline, baseIRI: data.baseIRI, fileName: undefined })
        } else {
          // No source configured yet: fall back to the default demo URL.
          finish({ kind: 'url', url: DEFAULT_RDF_URL, format }, { url: DEFAULT_RDF_URL, format, inline: undefined, baseIRI: undefined, fileName: undefined })
        }
      }

      const pickExplorerFile = (entry) => {
        const absolutePath = String(entry?.path ?? '').trim()
        if (absolutePath === '') return
        setSourceDraft(absolutePath)
        setError(null)
        // The explorer closes right away; the Host streaming load continues in
        // the editor. The path may be anywhere on the Host filesystem.
        load(absolutePath)
      }

      const loadExample = () => {
        setError(null)
        setBusy(true)
        loadDomain()
          .then((domain) => {
            const text = domain.rdf.EXAMPLE_ONTOLOGY_TTL
            const baseIRI = domain.rdf.EXAMPLE_ONTOLOGY_BASE
            return store.load({ kind: 'text', text, baseIRI, format: 'text/n3' })
              .then(() => {
                const snap = store.getSnapshot()
                patch({ url: '', format: 'text/n3', inline: text, baseIRI, fileName: undefined, viewState: undefined, viewStateSource: undefined, loadedAt: Date.now(), stats: snap.kg?.stats, entities: snap.kg?.entities, relations: snap.kg?.relations, ontology: snap.ontology ? domain.semantic.ontologySummary(snap.ontology) : undefined })
                setSourceDraft(null)
                setFormatDraft(null)
              })
          })
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
          .finally(() => setBusy(false))
      }

      const extract = () => {
        setError(null)
        plaza.transform(providerId, data)
          .then((result) => setCorpora(result.text))
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      }

      const kg = snapshot.kg
      const ontology = snapshot.ontology
      const stats = kg?.stats ?? null
      const metadata = data.metadata !== null && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
        ? data.metadata
        : null

      const classOptions = ontology !== null
        ? [...ontology.classIds].map((id) => ({ id, label: ontologyLabel(ontology, id) })).sort((a, b) => a.label.localeCompare(b.label))
        : []
      const relationOptions = kg !== null
        ? uniqueRelations(kg.edges)
        : []
      const filter = snapshot.viewState.filter ?? {}

      const setFilter = (partial) => {
        const vs = store.getSnapshot().viewState
        const next = { ...vs, filter: { ...(vs.filter ?? {}), ...partial } }
        store.setViewState(next)
        persistViewState(next)
      }

      const setMaxHops = (value) => {
        const parsed = Number.parseInt(value, 10)
        const hops = Number.isFinite(parsed) ? clamp(parsed, 1, MAX_HOPS) : DEFAULT_HOPS
        const next = { ...store.getSnapshot().viewState, maxHops: hops }
        store.setViewState(next)
        persistViewState(next)
      }

      // ---- slicing -------------------------------------------------------
      const isIterable = (v) => v !== null && v !== undefined && typeof v[Symbol.iterator] === 'function'
      const namespaceOptions = kg !== null && isIterable(kg.namespaces)
        ? [...kg.namespaces].sort().map((ns) => ({ id: ns, label: ns === '' ? '(no namespace)' : ns }))
        : []
      const namedGraphOptions = kg !== null && isIterable(kg.namedGraphs)
        ? [...kg.namedGraphs].sort().map((g) => ({ id: g, label: g }))
        : []
      const sliceFormParams = sliceForm.params ?? {}

      const setSliceParam = (key, value) => {
        setSliceForm((prev) => ({ ...prev, params: { ...(prev.params ?? {}), [key]: value } }))
      }
      const setSliceStrategy = (strategy) => {
        setSliceForm((prev) => {
          const params = { ...(prev.params ?? {}) }
          if (strategy === 'summarize' && (params.groupBy === undefined || params.groupBy === 'class' || params.groupBy === 'namespace' || params.groupBy === 'namedGraph' || params.groupBy === 'predicate')) params.groupBy = 'type'
          return { strategy, params }
        })
      }

      const applySlice = () => {
        setError(null)
        const params = normalizeSliceParams(sliceForm.strategy, sliceFormParams)
        const next = { ...store.getSnapshot().viewState, slice: { strategy: sliceForm.strategy, params } }
        store.setViewState(next)
        persistViewState(next)
      }
      const clearSlice = () => {
        const next = { ...store.getSnapshot().viewState, slice: null }
        store.setViewState(next)
        persistViewState(next)
      }

      const sliceParamsFields = () => {
        const sf = sliceForm.strategy
        if (sf === 'semantic') {
          return [
            h('div', { className: 'dsw-kgv-field', key: 'class' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceClassFilter),
              h('select', { className: 'dsw-kgv-select', value: sliceFormParams.classes?.[0] ?? '', onChange: (e) => setSliceParam('classes', e.target.value ? [e.target.value] : []) },
                [h('option', { key: '', value: '' }, en.allOption)].concat(classOptions.map((o) => h('option', { key: o.id, value: o.id }, o.label))))),
            h('div', { className: 'dsw-kgv-field', key: 'predicate' },
              h('label', { className: 'dsw-kgv-label' }, en.slicePredicateFilter),
              h('select', { className: 'dsw-kgv-select', value: sliceFormParams.predicates?.[0] ?? '', onChange: (e) => setSliceParam('predicates', e.target.value ? [e.target.value] : []) },
                [h('option', { key: '', value: '' }, en.allOption)].concat(relationOptions.map((o) => h('option', { key: o.predicate, value: o.predicate }, o.label))))),
            h('div', { className: 'dsw-kgv-field', key: 'namespace' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceNamespaceFilter),
              h('input', { type: 'text', className: 'dsw-kgv-input', value: Array.isArray(sliceFormParams.namespaces) ? sliceFormParams.namespaces.join(', ') : (sliceFormParams.namespaces ?? ''), placeholder: 'http://example.org/ns#', onChange: (e) => setSliceParam('namespaces', e.target.value) })),
            namedGraphOptions.length > 0
              ? h('div', { className: 'dsw-kgv-field', key: 'graph' },
                  h('label', { className: 'dsw-kgv-label' }, en.sliceNamedGraphFilter),
                  h('select', { className: 'dsw-kgv-select', value: sliceFormParams.namedGraphs?.[0] ?? '', onChange: (e) => setSliceParam('namedGraphs', e.target.value ? [e.target.value] : []) },
                    [h('option', { key: '', value: '' }, en.allOption)].concat(namedGraphOptions.map((o) => h('option', { key: o.id, value: o.id }, o.label)))))
              : null,
            h('div', { className: 'dsw-kgv-field', key: 'groupBy' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceGroupBy),
              h('select', { className: 'dsw-kgv-select', value: sliceFormParams.groupBy ?? '', onChange: (e) => setSliceParam('groupBy', e.target.value) },
                [
                  h('option', { key: '', value: '' }, en.sliceGroupByNone),
                  h('option', { key: 'class', value: 'class' }, en.sliceGroupByClass),
                  h('option', { key: 'namespace', value: 'namespace' }, en.sliceGroupByNamespace),
                  h('option', { key: 'namedGraph', value: 'namedGraph' }, en.sliceGroupByNamedGraph),
                  h('option', { key: 'predicate', value: 'predicate' }, en.sliceGroupByPredicate),
                ])),
          ]
        }
        if (sf === 'structural') {
          return [
            h('div', { className: 'dsw-kgv-field', key: 'focus' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceFocus),
              h('input', { type: 'text', className: 'dsw-kgv-input', value: sliceFormParams.focusId ?? '', placeholder: 'http://example.org/entity', onChange: (e) => setSliceParam('focusId', e.target.value) })),
            h('div', { className: 'dsw-kgv-field', key: 'depth' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceDepth),
              h('input', { type: 'number', min: 1, max: 10, step: 1, className: 'dsw-kgv-input', value: sliceFormParams.depth ?? 2, onChange: (e) => setSliceParam('depth', e.target.value) })),
            h('div', { className: 'dsw-kgv-field', key: 'budget' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceNodeBudget),
              h('input', { type: 'number', min: 1, max: 100000, step: 1, className: 'dsw-kgv-input', value: sliceFormParams.nodeBudget ?? 200, onChange: (e) => setSliceParam('nodeBudget', e.target.value) })),
            h('div', { className: 'dsw-kgv-field', key: 'limits' },
              h('label', { className: 'dsw-kgv-label' }, en.slicePredicateLimits),
              h('textarea', { className: 'dsw-kgv-corpora-box', style: { minHeight: 56 }, value: typeof sliceFormParams.predicateLimits === 'string' ? sliceFormParams.predicateLimits : JSON.stringify(sliceFormParams.predicateLimits ?? {}, null, 2), placeholder: '{"http://xmlns.com/foaf/0.1/knows": 3}', onChange: (e) => setSliceParam('predicateLimits', e.target.value) })),
          ]
        }
        if (sf === 'summarize') {
          return [
            h('div', { className: 'dsw-kgv-field', key: 'groupBy' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceSummaryGroupBy),
              h('select', { className: 'dsw-kgv-select', value: sliceFormParams.groupBy ?? 'type', onChange: (e) => setSliceParam('groupBy', e.target.value) },
                [
                  h('option', { key: 'type', value: 'type' }, en.sliceSummaryType),
                  h('option', { key: 'structure', value: 'structure' }, en.sliceSummaryStructure),
                  h('option', { key: 'full', value: 'full' }, en.sliceSummaryFull),
                ])),
            h('div', { className: 'dsw-kgv-field', key: 'maxClusters' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceMaxClusters),
              h('input', { type: 'number', min: 1, max: 500, step: 1, className: 'dsw-kgv-input', value: sliceFormParams.maxClusters ?? 30, onChange: (e) => setSliceParam('maxClusters', e.target.value) })),
          ]
        }
        if (sf === 'sparql') {
          return [
            h('div', { className: 'dsw-kgv-field', key: 'query' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceQuery),
              h('textarea', { className: 'dsw-kgv-corpora-box', style: { minHeight: 90, fontFamily: 'ui-monospace, Menlo, Consolas, monospace' }, value: sliceFormParams.query ?? '', placeholder: 'SELECT ?a ?b WHERE { ?a foaf:knows ?b . }', onChange: (e) => setSliceParam('query', e.target.value) }),
              h('div', { className: 'dsw-kgv-hint' }, en.sliceQueryHint)),
          ]
        }
        if (sf === 'shacl') {
          return [
            h('div', { className: 'dsw-kgv-field', key: 'shapeIds' },
              h('label', { className: 'dsw-kgv-label' }, en.sliceShapeIds),
              h('input', { type: 'text', className: 'dsw-kgv-input', value: Array.isArray(sliceFormParams.shapeIds) ? sliceFormParams.shapeIds.join(', ') : (sliceFormParams.shapeIds ?? ''), onChange: (e) => setSliceParam('shapeIds', e.target.value) })),
            h('div', { className: 'dsw-kgv-hint', key: 'hint' }, en.sliceNoShapes),
          ]
        }
        if (sf === 'owl') {
          return [
            h('div', { className: 'dsw-kgv-hint', key: 'hint' }, en.sliceOwlHint),
          ]
        }
        return null
      }

      const effectiveNodeColors = mergeNodeColors(data.nodeColors)
      const setNodeColor = (key, value) => patch({ nodeColors: { ...(data.nodeColors ?? {}), [key]: value } })
      const effectiveEdgeColors = mergeEdgeColors(data.edgeColors)
      const setEdgeColor = (key, value) => patch({ edgeColors: { ...(data.edgeColors ?? {}), [key]: value } })
      const resetColors = () => patch({ nodeColors: undefined, edgeColors: undefined })
      const nodeColorFields = [
        { key: 'class', label: en.legendClass },
        { key: 'resource', label: en.legendResource },
        { key: 'blank', label: en.legendBlank },
        { key: 'ghost', label: en.legendGhost },
        { key: 'cluster', label: en.legendCluster },
      ]
      const edgeColorFields = [
        { key: 'edge', label: en.edgeDirect },
        { key: 'aggregate', label: en.edgeAggregate },
        { key: 'hierarchy', label: en.edgeHierarchy },
        { key: 'typeEdge', label: en.edgeType },
        { key: 'axiom', label: en.edgeAxiom },
        { key: 'shape', label: en.edgeShape },
      ]

      return h('div', null,
        styles,
        h('div', { className: 'dsw-kgv-hint' }, en.configHint),
        h('div', { className: 'dsw-kgv-field' },
          h('label', { className: 'dsw-kgv-label' }, en.sourceLabel),
          h('div', { className: 'dsw-kgv-source-row' },
            h('input', {
              type: 'text', className: 'dsw-kgv-input', value: source,
              placeholder: en.sourcePlaceholder,
              onChange: (event) => setSourceDraft(event.target.value),
              // The default demo URL is long; selecting it on focus makes
              // pasting a replacement path/URL immediate.
              onFocus: (event) => { if (event.target.value === DEFAULT_RDF_URL) event.target.select() },
            }),
            h('button', {
              type: 'button', className: 'dsw-kgv-browse',
              title: canBrowse ? en.browse : en.explorerNoSession,
              'aria-label': en.browse, disabled: busy || !canBrowse,
              onClick: () => setExplorerOpen(true),
            }, '📁'),
          ),
          h('div', { className: 'dsw-kgv-hint' }, en.sourceHint),
        ),
        h('div', { className: 'dsw-kgv-section' },
          h('div', { className: 'dsw-kgv-palette-head' },
            h('span', { className: 'dsw-kgv-label' }, en.colorsLabel),
            h('button', { type: 'button', className: 'dsw-kgv-reset', onClick: resetColors }, en.resetColors)),
          h(FoldableGroup, {
            open: paletteFold.node,
            onToggle: () => setPaletteFold((prev) => ({ ...prev, node: !prev.node })),
            title: en.nodeColorsLabel,
          },
            nodeColorFields.map((item) =>
              h('div', { className: 'dsw-kgv-palette-row', key: item.key },
                h('span', { className: 'dsw-kgv-palette-name' }, item.label),
                h('input', {
                  type: 'color',
                  className: 'dsw-kgv-color',
                  value: effectiveNodeColors[item.key],
                  onChange: (event) => setNodeColor(item.key, event.target.value),
                })))),
          h(FoldableGroup, {
            open: paletteFold.edge,
            onToggle: () => setPaletteFold((prev) => ({ ...prev, edge: !prev.edge })),
            title: en.edgeColorsLabel,
          },
            edgeColorFields.map((item) =>
              h('div', { className: 'dsw-kgv-palette-row', key: item.key },
                h('span', { className: 'dsw-kgv-palette-name' }, item.label),
                h('input', {
                  type: 'color',
                  className: 'dsw-kgv-color',
                  value: effectiveEdgeColors[item.key],
                  onChange: (event) => setEdgeColor(item.key, event.target.value),
                }))))),
        h('div', { className: 'dsw-kgv-section' },
          h('label', { className: 'dsw-kgv-label' }, en.thumbnailsDirLabel),
          h('input', {
            type: 'text', className: 'dsw-kgv-input', value: data.thumbnailDir ?? '',
            placeholder: defaultDir !== '' ? defaultDir : en.thumbnailsDirPlaceholder,
            onChange: (event) => patch({ thumbnailDir: event.target.value }),
          }),
          defaultDir !== ''
            ? h('div', { className: 'dsw-kgv-hint' }, `${en.thumbnailsDirDefaultHint} ${defaultDir}`)
            : null),
        status === 'error' ? h('div', { className: 'dsw-kgv-hint' }, en.errorHint) : null,
        typeof data.fileName === 'string' && data.fileName !== ''
          ? h('div', { className: 'dsw-kgv-hint' }, `${en.fileLoaded}: ${data.fileName}`)
          : (typeof data.inline === 'string' && data.inline.trim() !== ''
              ? h('div', { className: 'dsw-kgv-hint' }, en.exampleLoaded)
              : null),
        h('div', { className: 'dsw-kgv-field' },
          h('label', { className: 'dsw-kgv-label' }, en.formatLabel),
          h('select', { className: 'dsw-kgv-select', value: format, onChange: (event) => setFormatDraft(event.target.value) },
            FORMATS.map((option) => h('option', { key: option.value, value: option.value }, option.label))),
        ),
        h('div', { className: 'dsw-kgv-field' },
          h('label', { className: 'dsw-kgv-label', style: { display: 'flex', alignItems: 'center', gap: 6 } },
            h('input', { type: 'checkbox', checked: data.serverLoad === true, onChange: (event) => patch({ serverLoad: event.target.checked }) }),
            en.serverLoadLabel)),
        data.serverLoad === true
          ? h('div', { className: 'dsw-kgv-field' },
              h('label', { className: 'dsw-kgv-label' }, en.serverLimitLabel),
              h('input', {
                type: 'number', min: 1000, max: MAX_SERVER_LIMIT, step: 1000,
                className: 'dsw-kgv-input',
                value: data.serverLimit ?? DEFAULT_SERVER_LIMIT,
                onChange: (event) => patch({ serverLimit: Number.parseInt(event.target.value, 10) || DEFAULT_SERVER_LIMIT }),
              }),
              h('div', { className: 'dsw-kgv-hint' }, `${en.serverLimitHint} ${en.serverLoadHint}`))
          : null,
        h('div', { className: 'dsw-kgv-inline-buttons' },
          h('button', { type: 'button', className: 'dsw-kgv-button', disabled: busy, onClick: () => load() }, busy ? en.loadingAction : en.load),
          h('button', { type: 'button', className: 'dsw-kgv-button', disabled: busy, onClick: loadExample }, en.example),
        ),
        error !== null ? h('div', { className: 'dsw-kgv-hint dsw-kgv-hint-error' }, `${en.loadFailed}: ${error}`) : null,

        h('div', { className: 'dsw-kgv-stats' },
          h('span', { className: 'dsw-kgv-label' }, en.summaryLabel),
          h('div', { className: 'dsw-kgv-stats-box' },
            stats === null ? en.noSummary : summaryLines(stats, ontology, data))),

        metadata !== null
          ? h('div', { className: 'dsw-kgv-section' },
              h('span', { className: 'dsw-kgv-label' }, en.metadataLabel),
              h('pre', { className: 'dsw-kgv-metadata-box' }, JSON.stringify(metadata, null, 2)))
          : null,

        ontology !== null
          ? h('div', { className: 'dsw-kgv-section' },
              h('span', { className: 'dsw-kgv-label' }, en.ontologyLabel),
              ontology.stats.classCount === 0
                ? h('div', { className: 'dsw-kgv-hint' }, en.noClasses)
                : h('div', { className: 'dsw-kgv-hint' },
                    `${en.classesLabel}: ${ontology.stats.classCount} · ${en.instancesLabel}: ${ontology.stats.instanceCount} · ${en.propertiesLabel}: ${ontology.stats.propertyCount}`))
          : null,

        kg !== null
          ? h('div', { className: 'dsw-kgv-section' },
              h('span', { className: 'dsw-kgv-label' }, en.displayLabel),
              h('div', { className: 'dsw-kgv-field' },
                h('label', { className: 'dsw-kgv-label' }, en.maxHopsLabel),
                h('input', {
                  type: 'number', min: 1, max: MAX_HOPS, step: 1,
                  className: 'dsw-kgv-input',
                  value: snapshot.viewState.maxHops ?? DEFAULT_HOPS,
                  onChange: (event) => setMaxHops(event.target.value),
                }),
                h('div', { className: 'dsw-kgv-hint' }, en.maxHopsHint)),
            )
          : null,

        kg !== null
          ? h('div', { className: 'dsw-kgv-section' },
              h('span', { className: 'dsw-kgv-label' }, en.filtersLabel),
              h('div', { className: 'dsw-kgv-field' },
                h('label', { className: 'dsw-kgv-label' }, en.filterClass),
                h('select', {
                  className: 'dsw-kgv-select',
                  value: filter.classes?.[0] ?? '',
                  onChange: (event) => setFilter({ classes: event.target.value ? [event.target.value] : [] }),
                },
                  [h('option', { key: '', value: '' }, en.allOption)].concat(classOptions.map((o) => h('option', { key: o.id, value: o.id }, o.label))))),
              h('div', { className: 'dsw-kgv-field' },
                h('label', { className: 'dsw-kgv-label' }, en.filterRelation),
                h('select', {
                  className: 'dsw-kgv-select',
                  value: filter.relations?.[0] ?? '',
                  onChange: (event) => setFilter({ relations: event.target.value ? [event.target.value] : [] }),
                },
                  [h('option', { key: '', value: '' }, en.allOption)].concat(relationOptions.map((o) => h('option', { key: o.predicate, value: o.predicate }, o.label))))),
              h('div', { className: 'dsw-kgv-field' },
                h('label', { className: 'dsw-kgv-label' }, en.filterText),
                h('input', { type: 'text', className: 'dsw-kgv-input', value: filter.text ?? '', placeholder: en.filterText, onChange: (event) => setFilter({ text: event.target.value }) })),
            )
          : null,

        kg !== null
          ? h('div', { className: 'dsw-kgv-section' },
              h('span', { className: 'dsw-kgv-label' }, en.sliceLabel),
              h('div', { className: 'dsw-kgv-field' },
                h('label', { className: 'dsw-kgv-label' }, en.sliceStrategy),
                h('select', { className: 'dsw-kgv-select', value: sliceForm.strategy, onChange: (event) => setSliceStrategy(event.target.value) },
                  Object.keys(SLICE_LABELS).map((key) => h('option', { key, value: key }, SLICE_LABELS[key])))),
              sliceParamsFields(),
              h('div', { className: 'dsw-kgv-inline-buttons' },
                h('button', { type: 'button', className: 'dsw-kgv-button', onClick: applySlice }, en.sliceApply),
                h('button', { type: 'button', className: 'dsw-kgv-button', onClick: clearSlice }, en.sliceClear)),
              h('div', { className: 'dsw-kgv-hint' }, en.sliceExpandHint),
            )
          : null,

        h('div', { className: 'dsw-kgv-corpora' },
          h('span', { className: 'dsw-kgv-label' }, en.corporaLabel),
          h('textarea', { className: 'dsw-kgv-corpora-box', readOnly: true, value: corpora ?? '', placeholder: en.corporaPlaceholder }),
        ),
        h('button', { type: 'button', className: 'dsw-kgv-button', onClick: extract }, en.extract),
        explorerOpen
          ? h(RdfFileExplorer, {
              sessionId,
              initialPath: explorerInitialPath,
              onPick: pickExplorerFile,
              onClose: () => setExplorerOpen(false),
            })
          : null,
      )
    }

    function normalizeSliceParams(strategy, params) {
      const p = params ?? {}
      const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x !== '') : [])
      const splitList = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '')
      const num = (v, fb) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? n : fb }
      const out = {}
      if (strategy === 'semantic') {
        out.classes = list(p.classes)
        out.predicates = list(p.predicates)
        out.namespaces = Array.isArray(p.namespaces) ? list(p.namespaces) : splitList(p.namespaces)
        out.namedGraphs = list(p.namedGraphs)
        out.groupBy = ['class', 'namespace', 'namedGraph', 'predicate'].includes(p.groupBy) ? p.groupBy : null
      } else if (strategy === 'structural') {
        out.focusId = String(p.focusId ?? '').trim()
        out.depth = num(p.depth, 2)
        out.nodeBudget = num(p.nodeBudget, 200)
        let limits = {}
        if (typeof p.predicateLimits === 'string' && p.predicateLimits.trim() !== '') {
          try { limits = JSON.parse(p.predicateLimits) } catch { limits = {} }
        } else if (p.predicateLimits !== null && typeof p.predicateLimits === 'object') {
          limits = p.predicateLimits
        }
        out.predicateLimits = limits !== null && typeof limits === 'object' ? limits : {}
      } else if (strategy === 'summarize') {
        out.groupBy = p.groupBy === 'structure' || p.groupBy === 'full' ? p.groupBy : 'type'
        out.maxClusters = num(p.maxClusters, 30)
      } else if (strategy === 'sparql') {
        out.query = String(p.query ?? '')
      } else if (strategy === 'shacl') {
        out.shapeIds = Array.isArray(p.shapeIds) ? list(p.shapeIds) : splitList(p.shapeIds)
      }
      // 'owl' has no parameters.
      return out
    }

    function summaryLines(stats, ontology, data) {
      const lines = [
        en.nodesEdges(stats.nodeCount, stats.edgeCount),
        `${en.entitiesLabel}: ${(data.entities ?? []).length}`,
        `${en.relationsLabel}: ${(data.relations ?? []).length}`,
        `${en.literalsLabel}: ${stats.literalCount ?? 0}`,
      ]
      if (ontology !== null && ontology.stats) {
        lines.push(`${en.classesLabel}: ${ontology.stats.classCount} · ${en.instancesLabel}: ${ontology.stats.instanceCount}`)
      }
      return lines.join(' · ')
    }

    function uniqueRelations(edges) {
      const map = new Map()
      for (const edge of edges) {
        if (edge.predicate === undefined) continue
        if (!map.has(edge.predicate)) map.set(edge.predicate, edge.label)
      }
      return [...map.entries()].map(([predicate, label]) => ({ predicate, label })).sort((a, b) => a.label.localeCompare(b.label))
    }

    /** A foldable (collapsible) editor group with a caret header. */
    function FoldableGroup({ open, onToggle, title, children }) {
      return h('div', { className: `dsw-kgv-foldable${open ? ' dsw-kgv-foldable-open' : ''}` },
        h('button', { type: 'button', className: 'dsw-kgv-foldable-head', onClick: onToggle },
          h('span', { className: 'dsw-kgv-foldable-caret' }, '▾'),
          h('span', { className: 'dsw-kgv-foldable-title' }, title)),
        open ? h('div', { className: 'dsw-kgv-foldable-body' }, children) : null,
      )
    }

    /**
     * Keep a render error inside the KGV view instead of letting it blank the
     * whole Plaza workspace. The full stack is logged and also shown so a
     * failing graph/source can be reported without opening DevTools.
     */
    class KgvRenderBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error, info) {
        console.error('dsh-kgv render failed:', error, info)
      }
      render() {
        if (this.state.error === null) return this.props.children
        const error = this.state.error
        const message = error instanceof Error ? error.message : String(error)
        const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : ''
        return h('div', { className: 'dsw-kgv-hint dsw-kgv-hint-error', style: { whiteSpace: 'pre-wrap', overflow: 'auto', padding: '12px' } },
          `${this.props.label} failed to render: ${message}`,
          stack !== '' ? `\n${stack}` : null)
      }
    }

    function KnowledgeGraphCanvasView(props) {
      return h(KgvRenderBoundary, { label: 'Knowledge Graph canvas' }, h(KnowledgeGraphCanvas, props))
    }

    function KnowledgeGraphEditorView(props) {
      return h(KgvRenderBoundary, { label: 'Knowledge Graph editor' }, h(KnowledgeGraphEditor, props))
    }

    // ---------------------------------------------------------------------
    // Registration
    // ---------------------------------------------------------------------
    return {
      inject: ['plazaClient', 'remote', 'remote:workspaceFiles', 'remote:terminal'],
      apply(ctx) {
        remote = ctx.remote
        const plaza = ctx.plazaClient
        if (plaza === undefined || typeof plaza.register !== 'function') {
          console.error('dsh-kgv: plazaClient is not available; the knowledge-graph view was not registered')
          return
        }
        const dispose = plaza.register({
          id: 'kgv',
          label: 'Knowledge Graph',
          canvas: KnowledgeGraphCanvasView,
          editor: KnowledgeGraphEditorView,
          openable: true,
          hideConfigSave: true,
        })
        ctx.effect(() => dispose, 'kgv: plaza data view')
      },
    }
  },
})
