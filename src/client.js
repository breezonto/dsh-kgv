/**
 * dsh-kgv — browser half (entry module).
 *
 * Adds a "Knowledge Graph" data view to Plaza (dsh-plaza), the same way
 * dsh-babylon does: `plazaClient.register({ id, label, canvas, editor })`.
 *
 * This entry is thin orchestration + presentation. The domain logic is split
 * into package-local chunks loaded on demand through `require.async`:
 *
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
    // seed its URL field before the rdf chunk loads).
    const DEFAULT_RDF_URL = 'https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3'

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
    // Cap the class-hierarchy tree in the editor so very large ontologies
    // (e.g. NCIt, ~300k classes) do not render hundreds of thousands of DOM
    // rows and crash the panel.
    const CLASS_TREE_MAX_ITEMS = 2000
    const CLASS_TREE_MAX_DEPTH = 40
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

    /** Read a local File's content as UTF-8 text. */
    function readLocalText(file) {
      return new Promise((resolve, reject) => {
        if (file === null || typeof FileReader === 'undefined') { reject(new Error('no file')); return }
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => reject(new Error('could not read file'))
        reader.readAsText(file)
      })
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
      typeLabel: 'Type',
      namespacePrefix: 'prefix',
      sameAsLabel: 'owl:sameAs',
      sourceLabel: 'RDF source (URL or file)',
      formatLabel: 'Format',
      load: 'Load',
      browse: 'Browse',
      fileLoaded: 'Loaded from file',
      invalidSource: 'Enter an http(s) URL, pick a local file with the 📁 button, or enable "Load on the server" and type a local filesystem path.',
      loadingAction: 'Loading…',
      example: 'Load example ontology',
      extract: 'Extract corpora',
      extracting: 'Extracting…',
      corporaLabel: 'LLM-readable corpora',
      corporaPlaceholder: 'Extract the graph as text an LLM can read.',
      summaryLabel: 'Graph summary',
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
      hierarchyLabel: 'Class hierarchy',
      noClasses: 'No ontology classes detected in this source.',
      hierarchyTruncated: (total, shown) => `Showing the first ${shown} of ${total} classes (too many to list fully).`,
      members: (n) => `${n} member${n === 1 ? '' : 's'}`,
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
        background-color: var(--dsw-alias-bg-layer-1);
        background-image: radial-gradient(circle, var(--dsw-alias-border-l2) 1px, transparent 1px);
        background-size: 24px 24px; }
      .dsw-kgv-canvas-frame { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
      .dsw-kgv-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
        padding: 24px; text-align: center; font-size: 13px; color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-base); }
      .dsw-kgv-topbar { position: absolute; top: 10px; left: 10px; right: 10px; display: flex; align-items: center;
        gap: 6px; z-index: 2; pointer-events: none; }
      .dsw-kgv-topbar > * { pointer-events: auto; }
      .dsw-kgv-breadcrumb { display: inline-flex; align-items: center; gap: 2px; flex-wrap: wrap;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 2px 4px; max-width: 54%; }
      .dsw-kgv-crumb { appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
        font-size: 12px; line-height: 20px; padding: 1px 6px; border-radius: 5px; cursor: pointer; white-space: nowrap; }
      .dsw-kgv-crumb:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.08)); }
      .dsw-kgv-crumb-active { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .dsw-kgv-crumb-sep { color: var(--dsw-alias-label-secondary); font-size: 12px; padding: 0 1px; }
      .dsw-kgv-back { appearance: none; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 20px; padding: 1px 8px; border-radius: 8px; cursor: pointer; }
      .dsw-kgv-back:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-namespace { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 36%;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 2px 8px; font-size: 11px; line-height: 20px; white-space: nowrap;
        color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-ns-key { flex: none; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-ns-prefix { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        color: var(--dsw-alias-label-primary); font-weight: 600; }
      .dsw-kgv-ns-sep { flex: none; color: var(--dsw-alias-label-secondary); opacity: 0.6; }
      .dsw-kgv-ns-uri { min-width: 0; overflow: hidden; text-overflow: ellipsis;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-badge { position: absolute; top: 10px; right: 10px; font-size: 12px; line-height: 20px;
        padding: 0 8px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); z-index: 2; }
      .dsw-kgv-legend { position: absolute; bottom: 10px; left: 10px; display: flex; gap: 12px; flex-wrap: wrap;
        font-size: 12px; line-height: 20px; color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        padding: 4px 10px; border-radius: 8px; z-index: 2; }
      .dsw-kgv-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
      .dsw-kgv-legend-dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
      .dsw-kgv-selected { position: absolute; top: 44px; left: 10px; width: 288px; max-width: calc(100vw - 20px);
        max-height: 70%; overflow-y: auto; background: var(--dsw-alias-bg-layer-2);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px;
        font-size: 12px; color: var(--dsw-alias-label-primary); z-index: 2; box-shadow: 0 4px 16px rgba(0,0,0,0.18); }
      .dsw-kgv-selected-head { display: flex; align-items: flex-start; gap: 8px; }
      .dsw-kgv-selected-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; margin-top: 4px;
        box-shadow: 0 0 0 3px var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.12)); }
      .dsw-kgv-selected-title-wrap { flex: 1; min-width: 0; }
      .dsw-kgv-selected-title { font-weight: 600; font-size: 13px; line-height: 18px; word-break: break-word; }
      .dsw-kgv-selected-kind-chip { display: inline-block; margin-top: 4px; font-size: 10px; line-height: 16px;
        padding: 0 7px; border-radius: 8px; color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.12)); font-weight: 600; letter-spacing: 0.02em; }
      .dsw-kgv-selected-meta { margin-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 8px; }
      .dsw-kgv-meta-row { display: flex; gap: 8px; align-items: baseline; }
      .dsw-kgv-meta-key { flex: none; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-meta-val { color: var(--dsw-alias-label-primary); font-weight: 500; word-break: break-word; }
      .dsw-kgv-selected-section { margin-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 8px; }
      .dsw-kgv-selected-section-title { font-size: 10px; font-weight: 600; letter-spacing: 0.06em;
        text-transform: uppercase; color: var(--dsw-alias-label-secondary); margin-bottom: 6px; }
      .dsw-kgv-prop { margin-bottom: 6px; }
      .dsw-kgv-prop:last-child { margin-bottom: 0; }
      .dsw-kgv-prop-name { font-size: 11px; line-height: 15px; color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-prop-value { line-height: 17px; color: var(--dsw-alias-label-primary); word-break: break-word; }
      .dsw-kgv-sameas .dsw-kgv-selected-section-title { color: #7cc4ff; }
      .dsw-kgv-sameas-row { display: flex; align-items: flex-start; gap: 7px; padding: 6px 9px; margin-bottom: 6px;
        background: rgba(124,196,255,0.08); border: 1px solid rgba(124,196,255,0.22); border-radius: 7px; }
      .dsw-kgv-sameas-row:last-child { margin-bottom: 0; }
      .dsw-kgv-sameas-arrow { flex: none; color: #7cc4ff; font-weight: 700; line-height: 17px; }
      .dsw-kgv-sameas-body { min-width: 0; }
      .dsw-kgv-sameas-value { color: #d6ebff; font-weight: 600; text-decoration: none; word-break: break-all; }
      .dsw-kgv-sameas-value:hover { color: #ffffff; text-decoration: underline; }
      .dsw-kgv-sameas-iri { display: block; color: var(--dsw-alias-label-secondary); font-size: 11px;
        word-break: break-all; margin-top: 1px; }
      .dsw-kgv-selected-hint { color: var(--dsw-alias-label-secondary); margin-top: 10px; padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l1); opacity: 0.75; line-height: 16px; }
      .dsw-kgv-relations { position: absolute; top: 44px; left: 10px; max-width: 300px; max-height: 62%;
        overflow-y: auto; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 8px 10px; font-size: 12px; color: var(--dsw-alias-label-primary);
        z-index: 2; box-shadow: 0 2px 12px rgba(0,0,0,0.14); }
      .dsw-kgv-relations-title { font-weight: 600; margin-bottom: 6px; }
      .dsw-kgv-relations-pair { margin-bottom: 8px; }
      .dsw-kgv-relations-head { font-weight: 600; margin-bottom: 2px; word-break: break-word; }
      .dsw-kgv-relations-line { color: var(--dsw-alias-label-secondary); padding-left: 8px; word-break: break-word; line-height: 18px; }
      .dsw-kgv-relations-clear { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px;
        line-height: 20px; padding: 1px 8px; border-radius: 6px; cursor: pointer; margin-top: 6px; }
      .dsw-kgv-relations-clear:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-thumb-preview { width: 34px; height: 34px; border-radius: 50%; object-fit: cover;
        border: 1.5px solid var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3, rgba(0,0,0,0.2)); }
      .dsw-kgv-thumb-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
      .dsw-kgv-thumb-offsets { display: flex; gap: 8px; margin-top: 6px; }
      .dsw-kgv-thumb-offsets label { flex: 1; }
      .dsw-kgv-thumb-offsets input { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: 12px; line-height: 18px; padding: 2px 6px; }
      .dsw-kgv-thumb-input { flex: 1; min-width: 0; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: 12px; line-height: 18px; padding: 2px 6px; }
      .dsw-kgv-thumb-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px;
        line-height: 18px; padding: 1px 7px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
      .dsw-kgv-thumb-btn:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-field { margin-bottom: 12px; }
      .dsw-kgv-label { display: block; font-size: 12px; color: var(--dsw-alias-label-secondary); margin-bottom: 4px; }
      .dsw-kgv-input, .dsw-kgv-select, .dsw-kgv-textarea { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: 13px; line-height: 20px; padding: 4px 8px; }
      .dsw-kgv-source-row { display: flex; align-items: center; gap: 6px; }
      .dsw-kgv-source-row .dsw-kgv-input { flex: 1; min-width: 0; }
      .dsw-kgv-browse { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
        font-size: 13px; line-height: 20px; padding: 4px 9px; border-radius: 6px; cursor: pointer; }
      .dsw-kgv-browse:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-browse:disabled { opacity: 0.55; cursor: default; }
      .dsw-kgv-button { appearance: none; width: 100%; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 13px;
        line-height: 24px; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
      .dsw-kgv-button:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-button:disabled { opacity: 0.55; cursor: default; }
      .dsw-kgv-stats { margin-top: 12px; }
      .dsw-kgv-stats-box { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: 12px; line-height: 18px; padding: 8px; }
      .dsw-kgv-corpora { margin-top: 12px; }
      .dsw-kgv-corpora-box { width: 100%; box-sizing: border-box; min-height: 90px; resize: vertical;
        background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; font-size: 12px; line-height: 18px;
        font-family: inherit; padding: 8px; }
      .dsw-kgv-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 8px; word-break: break-word; }
      .dsw-kgv-hint-error { color: var(--dsw-alias-state-error-primary); }
      .dsw-kgv-section { margin-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 12px; }
      .dsw-kgv-tree { margin: 0; padding: 0; list-style: none; }
      .dsw-kgv-tree-row { appearance: none; border: 0; background: transparent; display: flex; align-items: center; gap: 6px;
        width: 100%; text-align: left; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 22px;
        padding: 1px 6px; border-radius: 5px; cursor: pointer; }
      .dsw-kgv-tree-row:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsw-kgv-tree-count { color: var(--dsw-alias-label-secondary); }
      .dsw-kgv-tree-node { padding-left: 12px; }
      .dsw-kgv-inline-buttons { display: flex; gap: 8px; }
      .dsw-kgv-inline-buttons .dsw-kgv-button { flex: 1; }
      .dsw-kgv-palette-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
      .dsw-kgv-palette-head .dsw-kgv-label { margin-bottom: 0; }
      .dsw-kgv-reset { appearance: none; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px;
        line-height: 20px; padding: 0 8px; border-radius: 6px; cursor: pointer; }
      .dsw-kgv-reset:hover { background: var(--dsw-alias-bg-layer-1); }
      .dsw-kgv-palette-row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
      .dsw-kgv-palette-name { flex: 1; font-size: 12px; color: var(--dsw-alias-label-primary); }
      .dsw-kgv-foldable { border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsw-kgv-foldable:last-child { border-bottom: 0; }
      .dsw-kgv-foldable-head { appearance: none; -webkit-appearance: none; border: 0; background: transparent;
        display: flex; align-items: center; gap: 6px; width: 100%; text-align: left;
        color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 22px;
        padding: 3px 0; cursor: pointer; border-radius: 5px; }
      .dsw-kgv-foldable-head:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsw-kgv-foldable-caret { display: inline-block; width: 12px; text-align: center;
        color: var(--dsw-alias-label-secondary); font-size: 11px;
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
    function KnowledgeGraphCanvas({ record, status, onChange, plaza, providerId, registerCapture, registerSerialize }) {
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
      const selectionRef = React.useRef([])
      selectionRef.current = selection

      const data = record ?? {}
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
        viewRef.current = view
        setViewMeta(view.meta)
        setSelected((current) => (current !== null && view.nodes.some((n) => n.id === current) ? current : null))
        await engine.render(view, opts !== null && typeof opts === 'object' ? { seed: opts.seed ?? null, fixed: opts.fixed ?? null } : {})
        engine.setSelection(selectionRef.current)
        engine.setThumbnails(thumbnailsRef.current)
      }

      React.useEffect(() => {
        if (!engineReady || !domainReady) return
        void renderRef.current().catch((error) => console.error('dsh-kgv: render failed', error))
      }, [snapshot.kg, snapshot.viewState, snapshot.ontology, engineReady, domainReady])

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
    // Editor
    // ---------------------------------------------------------------------
    function KnowledgeGraphEditor({ record, status, onChange, plaza, providerId }) {
      const store = getStore(providerId)
      const snapshot = useStore(store)

      const data = record ?? {}
      const [url, setUrl] = React.useState(() => {
        if (typeof data.url === 'string' && data.url.trim() !== '') return data.url
        if (typeof data.fileName === 'string' && data.fileName !== '') return data.fileName
        return DEFAULT_RDF_URL
      })
      const [format, setFormat] = React.useState(data.format ?? 'auto')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [corpora, setCorpora] = React.useState(null)
      const [defaultDir, setDefaultDir] = React.useState('')
      const [paletteFold, setPaletteFold] = React.useState({ node: true, edge: true })
      const [sliceForm, setSliceForm] = React.useState({ strategy: 'semantic', params: { groupBy: 'class', classes: [], predicates: [], namespaces: [], namedGraphs: [] } })
      const fileInputRef = React.useRef(null)
      const fileRef = React.useRef(null)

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

      const load = () => {
        const value = (url || '').trim()
        setError(null)
        setBusy(true)

        const finish = async (source, persistPatch) => {
          try {
            await store.load(source)
            const domain = await loadDomain()
            const snap = store.getSnapshot()
            patch({ ...persistPatch, stats: snap.kg?.stats, entities: snap.kg?.entities, relations: snap.kg?.relations, ontology: snap.ontology ? domain.semantic.ontologySummary(snap.ontology) : undefined })
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
          } finally {
            setBusy(false)
          }
        }

        if (/^https?:\/\//i.test(value)) {
          // http(s) URL (browser fetch, or server streaming when enabled).
          finish({ kind: 'url', url: value, format, serverLoad: data.serverLoad === true, limit: data.serverLimit }, { url: value, format, inline: undefined, baseIRI: undefined, fileName: undefined })
        } else if (data.serverLoad === true && value !== '') {
          // Server-side streaming: a local filesystem path.
          finish({ kind: 'url', url: value, format, serverLoad: true, limit: data.serverLimit }, { url: value, format, inline: undefined, baseIRI: undefined, fileName: undefined })
        } else if (fileRef.current !== null) {
          // Local file picked via the browse button.
          const file = fileRef.current
          readLocalText(file)
            .then((text) => {
              const baseIRI = `file://${file.name}`
              finish({ kind: 'text', text, baseIRI, format }, { url: '', format, inline: text, baseIRI, fileName: file.name })
            })
            .catch((err) => { setError(err instanceof Error ? err.message : String(err)); setBusy(false) })
        } else if (value === '') {
          // No URL and no picked file: fall back to the default demo URL.
          finish({ kind: 'url', url: DEFAULT_RDF_URL, format }, { url: DEFAULT_RDF_URL, format, inline: undefined, baseIRI: undefined, fileName: undefined })
        } else {
          // A non-empty value that is neither an http(s) URL nor a picked file
          // (e.g. a filesystem path). The browser cannot read that directly, so
          // report it instead of silently loading the demo data.
          setError(en.invalidSource)
          setBusy(false)
        }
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
                patch({ url: '', format: 'text/n3', inline: text, baseIRI, fileName: undefined, stats: snap.kg?.stats, entities: snap.kg?.entities, relations: snap.kg?.relations, ontology: snap.ontology ? domain.semantic.ontologySummary(snap.ontology) : undefined })
              })
          })
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
          .finally(() => setBusy(false))
      }

      const onPickFile = (event) => {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        if (!file) return
        // Retain the File object and put its name into the source field; the
        // actual text is read when the user clicks Load. (For very large files,
        // prefer the "Load on the server" streaming path, which reads the file
        // in chunks on the Host instead of in the browser.)
        fileRef.current = file
        setUrl(file.name)
        setError(null)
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
          h('label', { className: 'dsw-kgv-label' }, en.sourceLabel),
          h('div', { className: 'dsw-kgv-source-row' },
            h('input', {
              type: 'text', className: 'dsw-kgv-input', value: url,
              placeholder: 'https://…/graph.ttl, a local file, or a filesystem path (server load)',
              onChange: (event) => setUrl(event.target.value),
            }),
            h('button', {
              type: 'button', className: 'dsw-kgv-browse', title: en.browse,
              disabled: busy,
              onClick: () => { if (fileInputRef.current !== null) fileInputRef.current.click() },
            }, '📁'),
          ),
        ),
        h('div', { className: 'dsw-kgv-field' },
          h('label', { className: 'dsw-kgv-label' }, en.formatLabel),
          h('select', { className: 'dsw-kgv-select', value: format, onChange: (event) => setFormat(event.target.value) },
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
          h('button', { type: 'button', className: 'dsw-kgv-button', disabled: busy, onClick: load }, busy ? en.loadingAction : en.load),
          h('button', { type: 'button', className: 'dsw-kgv-button', disabled: busy, onClick: loadExample }, en.example),
        ),
        h('input', {
          ref: fileInputRef, type: 'file',
          accept: '.ttl,.n3,.nt,.owl,.rdf,.trig,.turtle,.jsonld,text/turtle,text/n3,application/n-triples,application/rdf+xml,application/owl+xml',
          style: { display: 'none' }, disabled: busy, onChange: onPickFile,
        }),
        error !== null ? h('div', { className: 'dsw-kgv-hint dsw-kgv-hint-error' }, `${en.loadFailed}: ${error}`) : null,

        h('div', { className: 'dsw-kgv-stats' },
          h('span', { className: 'dsw-kgv-label' }, en.summaryLabel),
          h('div', { className: 'dsw-kgv-stats-box' },
            stats === null ? en.noSummary : summaryLines(stats, ontology, data))),

        ontology !== null
          ? h('div', { className: 'dsw-kgv-section' },
              h('span', { className: 'dsw-kgv-label' }, en.ontologyLabel),
              ontology.stats.classCount === 0
                ? h('div', { className: 'dsw-kgv-hint' }, en.noClasses)
                : h('div', null,
                    h('div', { className: 'dsw-kgv-hint' },
                      `${en.classesLabel}: ${ontology.stats.classCount} · ${en.instancesLabel}: ${ontology.stats.instanceCount} · ${en.propertiesLabel}: ${ontology.stats.propertyCount}`),
                    h('span', { className: 'dsw-kgv-label', style: { marginTop: 8 } }, en.hierarchyLabel),
                    ontology.stats.classCount > CLASS_TREE_MAX_ITEMS
                      ? h('div', { className: 'dsw-kgv-hint' }, en.hierarchyTruncated(ontology.stats.classCount, CLASS_TREE_MAX_ITEMS))
                      : null,
                    h(ClassTree, {
                      ontology,
                      onFocus: (id) => {
                        const next = { level: 'class', focusId: id, maxHops: DEFAULT_HOPS, filter: filter ?? {} }
                        store.setViewState(next)
                        persistViewState(next)
                      },
                    })),
            )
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

    function ClassTree({ ontology, onFocus }) {
      const budget = { remaining: CLASS_TREE_MAX_ITEMS }
      const roots = [...ontology.classIds]
        .filter((id) => !(ontology.subclassOf.get(id)?.size > 0))
        .sort()
      const items = []
      for (const id of roots) {
        if (budget.remaining <= 0) break
        items.push(h(ClassTreeItem, { key: id, id, ontology, onFocus, depth: 0, budget }))
      }
      return h('ul', { className: 'dsw-kgv-tree' }, items)
    }

    function ClassTreeItem({ id, ontology, onFocus, depth, budget }) {
      budget.remaining -= 1
      const children = ontology.superclassOf.get(id)
      const memberCount = ontology.instancesOf.get(id)?.size ?? 0
      const kids = []
      if (depth < CLASS_TREE_MAX_DEPTH && children !== undefined && children.size > 0 && budget.remaining > 0) {
        for (const child of [...children].sort()) {
          if (budget.remaining <= 0) break
          kids.push(h(ClassTreeItem, { key: child, id: child, ontology, onFocus, depth: depth + 1, budget }))
        }
      }
      return h('li', null,
        h('button', { type: 'button', className: 'dsw-kgv-tree-row', style: { paddingLeft: `${6 + depth * 12}px` }, onClick: () => onFocus(id) },
          h('span', null, ontologyLabel(ontology, id)),
          h('span', { className: 'dsw-kgv-tree-count' }, en.members(memberCount))),
        kids.length > 0 ? h('ul', { className: 'dsw-kgv-tree' }, kids) : null,
      )
    }

    // ---------------------------------------------------------------------
    // Registration
    // ---------------------------------------------------------------------
    return {
      inject: ['plazaClient'],
      apply(ctx) {
        const plaza = ctx.plazaClient
        if (plaza === undefined || typeof plaza.register !== 'function') {
          console.error('dsh-kgv: plazaClient is not available; the knowledge-graph view was not registered')
          return
        }
        const dispose = plaza.register({
          id: 'kgv',
          label: 'Knowledge Graph',
          canvas: KnowledgeGraphCanvas,
          editor: KnowledgeGraphEditor,
        })
        ctx.effect(() => dispose, 'kgv: plaza data view')
      },
    }
  },
})
