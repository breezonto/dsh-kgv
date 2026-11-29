/**
 * dsh-kgv — browser half.
 *
 * Adds a "Knowledge Graph" data view to Plaza (dsh-plaza), exactly the way
 * dsh-babylon does: `plazaClient.register({ id, label, canvas, editor })`.
 *
 * The implementation is deliberately layered so the knowledge-graph
 * visualization and RDF parsing can be swapped without touching the React
 * view or the Plaza registration:
 *
 *   ┌──────────────────────── KnowledgeGraphCanvas (React) ────────────────────────┐
 *   │  talks only to the `KnowledgeGraphEngine` interface + the `KnowledgeGraph`   │
 *   │  data model. It never references sigma.js.                                   │
 *   └───────────────────────────────┬──────────────────────────────────────────────┘
 *                                    │
 *                    KnowledgeGraphEngine (portable seam)
 *                    · mount(container, handlers)
 *                    · render(graph)   · fit()   · destroy()
 *                                    │
 *     ┌──────────────────────────────┴──────────────────────────────┐
 *     │ createSigmaEngine (sigma.js adapter, registered in           │
 *     │ KG_ENGINE_REGISTRY)  …future: createCytoscapeEngine,        │
 *     │                       createVisEngine, createD3Engine        │
 *     └─────────────────────────────────────────────────────────────┘
 *
 *   ┌──────────────────────── KnowledgeGraphEditor (React) ─────────────────────────┐
 *   │  fetches RDF from a URL and parses it through the `RdfParser` interface.      │
 *   └───────────────────────────────┬──────────────────────────────────────────────┘
 *                                    │
 *                    RdfParser (portable seam)
 *                    · parse(text, { format, baseIRI }) → KnowledgeGraph
 *                                    │
 *     ┌──────────────────────────────┴──────────────────────────────┐
 *     │ createN3RdfParser (N3.js adapter)  …future: rdfxml parser,  │
 *     │                       server-side parser, JSON-LD parser    │
 *     └─────────────────────────────────────────────────────────────┘
 *
 *   KnowledgeGraph (engine- and parser-agnostic data model)
 *     { nodes: [{ id, label, kind: 'resource'|'blank', props }],
 *       edges: [{ id, source, target, label }], stats, entities, relations }
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // ---------------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------------
    const SIGMA_URL = 'https://cdn.jsdelivr.net/npm/sigma@3.0.0/+esm'
    const GRAPHOLOGY_URL = 'https://cdn.jsdelivr.net/npm/graphology@0.25.4/+esm'
    const FORCE_ATLAS2_URL = 'https://cdn.jsdelivr.net/npm/graphology-layout-forceatlas2@0.10.1/+esm'
    const N3_URL = 'https://cdn.jsdelivr.net/npm/n3@2.13.12/+esm'
    // Tim Berners-Lee's FOAF card — a small, real, CORS-enabled RDF document.
    const DEFAULT_RDF_URL = 'https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3'

    const en = {
      loading: 'Loading knowledge graph…',
      loadError: 'Could not load the knowledge graph',
      loadFailed: 'Load failed',
      empty: 'No RDF triples found in this source.',
      nodesEdges: (nodes, edges) => `${nodes} nodes · ${edges} edges`,
      legendResource: 'Resource',
      legendBlank: 'Blank node',
      selectedHint: 'Click empty space to clear',
      propsLabel: 'Properties',
      sourceLabel: 'RDF source URL',
      formatLabel: 'Format',
      load: 'Load',
      loadingAction: 'Loading…',
      extract: 'Extract corpora',
      extracting: 'Extracting…',
      corporaLabel: 'LLM-readable corpora',
      corporaPlaceholder: 'Extract the graph as text an LLM can read.',
      summaryLabel: 'Graph summary',
      noSummary: 'Load a source to see its summary.',
      errorHint: 'The persisted record could not be loaded; edits will overwrite it.',
      formatAuto: 'Auto-detect (Turtle / N3 / N-Triples)',
      formatN3: 'Turtle / N3',
      formatNTriples: 'N-Triples',
      entitiesLabel: 'Entities',
      relationsLabel: 'Relations',
      literalsLabel: 'Literal values',
    }

    const FORMATS = [
      { value: 'auto', label: en.formatAuto },
      { value: 'text/n3', label: en.formatN3 },
      { value: 'application/n-triples', label: en.formatNTriples },
    ]

    // Well-known namespaces used to render readable `prefix:local` labels.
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
      ['doap', 'http://usefulinc.com/ns/doap#'],
      ['skos', 'http://www.w3.org/2004/02/skos/core#'],
      ['sioc', 'http://rdfs.org/sioc/ns#'],
      ['solid', 'http://www.w3.org/ns/solid/terms#'],
      ['space', 'http://www.w3.org/ns/pim/space#'],
      ['ldp', 'http://www.w3.org/ns/ldp#'],
      ['cert', 'http://www.w3.org/ns/auth/cert#'],
      ['rsa', 'http://www.w3.org/ns/auth/rsa#'],
      ['cc', 'http://creativecommons.org/ns#'],
      ['w3c', 'http://www.w3.org/data#'],
      ['card', 'https://www.w3.org/People/Berners-Lee/card#'],
    ]
    const PREFIX_ENTRIES = PREFIXES
      .map(([prefix, ns]) => ({ prefix, ns }))
      .sort((a, b) => b.ns.length - a.ns.length)

    // ---------------------------------------------------------------------------
    // Small helpers
    // ---------------------------------------------------------------------------
    function readToken(name, fallback) {
      try {
        // DSH theme tokens are defined on `body` (and `body[data-ds-dark-theme]`),
        // not on `<html>`, so read from `body` to get the active theme's value.
        const root = document.body || document.documentElement
        const value = window.getComputedStyle(root).getPropertyValue(name).trim()
        return value || fallback
      } catch (error) {
        return fallback
      }
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    function truncate(text, max) {
      const s = String(text ?? '')
      return s.length <= max ? s : `${s.slice(0, max - 1)}…`
    }

    /** Render a compact, human-readable label for an IRI. */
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

    function detectFormat(text, requested) {
      if (requested === 'application/n-triples') return 'application/n-triples'
      if (requested === 'text/n3') return 'text/n3'
      // Auto-detect: N-Triples starts with `<subject> <predicate> <object>`.
      for (const raw of String(text ?? '').split('\n')) {
        const line = raw.trim()
        if (line === '' || line.startsWith('#')) continue
        return /^<\S+>\s+<\S+>\s+[<"_:]/.test(line) ? 'application/n-triples' : 'text/n3'
      }
      return 'text/n3'
    }

    // ---------------------------------------------------------------------------
    // Knowledge Graph data model (engine- and parser-agnostic)
    // ---------------------------------------------------------------------------
    // node: { id, label, kind: 'resource' | 'blank', value, props: [{label,value}] }
    // edge: { id, source, target, label }
    // The model deliberately carries no layout coordinates: layout is an engine
    // concern, so the persisted record stays portable across engines.

    // ---------------------------------------------------------------------------
    // RDF parsing seam
    // ---------------------------------------------------------------------------
    // RdfParser = { parse(text, { format, baseIRI }) -> Promise<KnowledgeGraph> }

    /** Build a KnowledgeGraph from an array of N3.js quads (RDF terms). */
    function buildKnowledgeGraph(quads) {
      const nodeMap = new Map()
      const edges = []
      const relationCounts = new Map()
      let literalCount = 0

      function termId(term) {
        if (term.termType === 'BlankNode') return `_:${term.value}`
        if (term.termType === 'NamedNode') return term.value
        if (term.termType === 'Literal') return `literal:${term.value}`
        return String(term.value ?? 'term')
      }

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

      for (const quad of quads ?? []) {
        if (quad === null || quad === undefined) continue
        const { subject, predicate, object } = quad
        const predLabel = prettify(predicate && predicate.value)
        relationCounts.set(predLabel, (relationCounts.get(predLabel) || 0) + 1)

        if (object && object.termType === 'Literal') {
          literalCount += 1
          const subjectNode = ensureNode(subject)
          subjectNode.props.push({ label: predLabel, value: truncate(object.value, 72) })
          continue
        }

        const source = ensureNode(subject)
        const target = ensureNode(object)
        edges.push({ id: `e${edges.length}`, source: source.id, target: target.id, label: predLabel })
      }

      const nodes = [...nodeMap.values()]
      const entities = [...new Set(nodes.filter((n) => n.kind === 'resource').map((n) => n.label))].filter(Boolean)
      const relations = [...relationCounts.keys()]
      const stats = { nodeCount: nodes.length, edgeCount: edges.length, literalCount }
      return { nodes, edges, stats, entities: entities.slice(0, 200), relations }
    }

    /** Default RDF parser adapter (N3.js), registered in RDF_PARSER_REGISTRY. */
    function createN3RdfParser() {
      let mod = null
      let loading = null
      function load() {
        if (loading === null) {
          loading = import(N3_URL)
            .then((m) => { mod = m; return m })
            .catch((error) => { loading = null; throw error })
        }
        return loading
      }
      return {
        async parse(text, options = {}) {
          const n3 = await load()
          const format = detectFormat(text, options.format)
          const parser = new n3.Parser({ format, baseIRI: options.baseIRI })
          const quads = await Promise.resolve(parser.parse(text))
          return buildKnowledgeGraph(quads)
        },
      }
    }

    const RDF_PARSER_REGISTRY = { n3: createN3RdfParser }

    // One parser instance is enough: the adapter caches the N3 module and the
    // browser caches the imported module.
    const n3Parser = createN3RdfParser()

    async function fetchRdf(url, format = 'auto') {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`)
      const text = await response.text()
      return n3Parser.parse(text, { format, baseIRI: url })
    }

    // ---------------------------------------------------------------------------
    // Knowledge Graph engine seam
    // ---------------------------------------------------------------------------
    // KnowledgeGraphEngine = {
    //   render(graph): Promise<void>  — build the underlying graph, lay it out,
    //                                   and draw it into the mounted container.
    //   fit(): void                   — fit the camera to the graph.
    //   destroy(): void               — release all renderer resources.
    // }
    // `createSigmaEngine(container, handlers)` is the sigma.js adapter; future
    // adapters implement the same object shape and register in KG_ENGINE_REGISTRY.

    function createSigmaEngine(container, handlers = {}) {
      let sigma = null
      let graph = null
      let deps = null
      let depsLoading = null
      let hovered = null
      let pinned = null
      let disposed = false
      let renderSeq = 0
      let resizeObserver = null

      function loadDeps() {
        if (depsLoading === null) {
          depsLoading = Promise.all([
            import(SIGMA_URL),
            import(GRAPHOLOGY_URL),
            import(FORCE_ATLAS2_URL),
          ])
            .then(([sigmaMod, graphMod, fa2Mod]) => {
              deps = {
                Sigma: sigmaMod.default,
                MultiDirectedGraph: graphMod.MultiDirectedGraph,
                forceAtlas2: fa2Mod.default,
              }
              return deps
            })
            .catch((error) => { depsLoading = null; throw error })
        }
        return depsLoading
      }

      function palette() {
        return {
          label: readToken('--dsw-alias-label-primary', '#171717'),
          muted: readToken('--dsw-alias-label-secondary', '#737373'),
          brand: readToken('--dsw-alias-brand-primary', '#247bbf'),
          edge: readToken('--dsw-alias-label-primary', '#374151'),
          blank: readToken('--dsw-alias-state-warn-primary', '#d97706'),
        }
      }

      // sigma.js hard-codes a white pill behind the hovered node label. Instead,
      // fill the pill with the node's own color (blue resource / orange blank)
      // and keep the label name white, so the hovered label always stands out.
      function drawNodeHover(context, node, settings) {
        const labelSize = settings.labelSize ?? 14
        const labelFont = settings.labelFont ?? 'Arial'
        const labelWeight = settings.labelWeight ?? 'normal'
        context.font = `${labelWeight} ${labelSize}px ${labelFont}`
        context.fillStyle = typeof node.pillColor === 'string' && node.pillColor !== ''
          ? node.pillColor
          : (typeof node.color === 'string' ? node.color : '#247bbf')
        context.shadowOffsetX = 0
        context.shadowOffsetY = 0
        context.shadowBlur = 8
        context.shadowColor = '#000'

        const pad = 2
        if (typeof node.label === 'string') {
          const textWidth = context.measureText(node.label).width
          const pillWidth = Math.round(textWidth + 5)
          const pillHeight = Math.round(labelSize + 2 * pad)
          const radius = Math.max(node.size, labelSize / 2) + pad
          const angle = Math.asin(pillHeight / 2 / radius)
          const offset = Math.sqrt(Math.abs(Math.pow(radius, 2) - Math.pow(pillHeight / 2, 2)))
          context.beginPath()
          context.moveTo(node.x + offset, node.y + pillHeight / 2)
          context.lineTo(node.x + radius + pillWidth, node.y + pillHeight / 2)
          context.lineTo(node.x + radius + pillWidth, node.y - pillHeight / 2)
          context.lineTo(node.x + offset, node.y - pillHeight / 2)
          context.arc(node.x, node.y, radius, angle, -angle)
          context.closePath()
          context.fill()
        } else {
          context.beginPath()
          context.arc(node.x, node.y, node.size + pad, 0, Math.PI * 2)
          context.closePath()
          context.fill()
        }

        context.shadowOffsetX = 0
        context.shadowOffsetY = 0
        context.shadowBlur = 0
        if (node.label) {
          context.fillStyle = '#ffffff'
          context.fillText(node.label, node.x + node.size + 3, node.y + labelSize / 3)
        }
      }

      function seedCircular(g) {
        const order = g.order || 0
        const radius = Math.max(24, Math.sqrt(order) * 16)
        let i = 0
        g.forEachNode((node) => {
          const angle = (i / Math.max(1, order)) * Math.PI * 2
          g.setNodeAttribute(node, 'x', Math.cos(angle) * radius)
          g.setNodeAttribute(node, 'y', Math.sin(angle) * radius)
          i += 1
        })
      }

      function positionsValid(g) {
        let valid = true
        g.forEachNode((node, attrs) => {
          if (!Number.isFinite(attrs.x) || !Number.isFinite(attrs.y)) valid = false
        })
        return valid
      }

      function layout(g) {
        seedCircular(g)
        try {
          deps.forceAtlas2.assign(g, {
            iterations: 150,
            settings: { gravity: 1, scalingRatio: 10, slowDown: 1, strongGravityMode: true, barnesHutOptimize: false },
          })
          if (!positionsValid(g)) seedCircular(g)
        } catch (error) {
          console.warn('dsh-kgv: forceAtlas2 layout failed, keeping circular layout', error)
        }
      }

      function buildGraphology(kg) {
        const g = new deps.MultiDirectedGraph()
        const c = palette()
        const degree = new Map()
        for (const edge of kg.edges) {
          degree.set(edge.source, (degree.get(edge.source) || 0) + 1)
          degree.set(edge.target, (degree.get(edge.target) || 0) + 1)
        }
        for (const node of kg.nodes) {
          const d = degree.get(node.id) || 0
          const size = clamp(7 + Math.sqrt(d) * 2, 7, 18)
          const color = node.kind === 'blank' ? c.blank : c.brand
          g.addNode(node.id, { label: node.label, kind: node.kind, size, color, pillColor: color })
        }
        for (const edge of kg.edges) {
          if (!g.hasNode(edge.source) || !g.hasNode(edge.target)) continue
          g.addEdgeWithKey(edge.id, edge.source, edge.target, { label: edge.label, color: c.edge, size: 3 })
        }
        return g
      }

      function focusNode() {
        return hovered !== null ? hovered : pinned
      }

      function applyHighlight() {
        if (sigma === null || graph === null) return
        try {
          const focused = focusNode()
          if (focused === null) {
            sigma.setSetting('nodeReducer', null)
            sigma.setSetting('edgeReducer', null)
          } else {
            const c = palette()
            sigma.setSetting('nodeReducer', (node, data) => {
              if (node === focused || graph.hasEdge(focused, node) || graph.hasEdge(node, focused)) {
                return { ...data, zIndex: 10, color: c.brand, size: Math.max(6, (data.size || 6) * 1.3) }
              }
              return { ...data, color: c.muted, label: '', size: Math.max(2, (data.size || 6) * 0.55) }
            })
            sigma.setSetting('edgeReducer', (edge, data) => {
              const ext = graph.extremities(edge)
              if (ext[0] === focused || ext[1] === focused) return { ...data, color: c.brand, size: 2.5 }
              return { ...data, color: c.muted, size: 0.6, label: '' }
            })
          }
          sigma.refresh()
        } catch (error) {
          console.warn('dsh-kgv: highlight failed', error)
        }
      }

      function settings() {
        const c = palette()
        return {
          defaultNodeType: 'circle',
          defaultEdgeType: 'arrow',
          defaultDrawNodeHover: drawNodeHover,
          renderLabels: true,
          renderEdgeLabels: true,
          labelColor: { color: c.label },
          labelSize: 13,
          labelWeight: 'bold',
          edgeLabelColor: { color: c.label },
          edgeLabelSize: 11,
          edgeLabelWeight: 'bold',
          minEdgeThickness: 2,
          minCameraRatio: 0.2,
          maxCameraRatio: 6,
          enableEdgeEvents: false,
        }
      }

      function bindEvents() {
        sigma.on('enterNode', ({ node }) => { hovered = node; applyHighlight(); if (handlers.onNodeHover) handlers.onNodeHover(node) })
        sigma.on('leaveNode', () => { hovered = null; applyHighlight() })
        sigma.on('clickNode', ({ node }) => {
          pinned = pinned === node ? null : node
          applyHighlight()
          if (handlers.onNodeClick) handlers.onNodeClick(pinned)
        })
        sigma.on('clickStage', () => { pinned = null; applyHighlight(); if (handlers.onStageClick) handlers.onStageClick() })
      }

      function fit() {
        if (sigma === null) return
        try {
          sigma.getCamera().animatedReset({ duration: 350 })
        } catch (error) {
          try { sigma.refresh() } catch (error2) { /* noop */ }
        }
      }

      function observeResize() {
        if (typeof window.ResizeObserver !== 'function' || container === null) return
        if (resizeObserver === null) {
          resizeObserver = new window.ResizeObserver(() => {
            if (sigma === null) return
            try { sigma.resize(); sigma.refresh() } catch (error) { /* noop */ }
          })
        }
        resizeObserver.observe(container)
      }

      async function render(kg) {
        const seq = ++renderSeq
        await loadDeps()
        if (disposed || seq !== renderSeq) return
        if (sigma !== null) { try { sigma.kill() } catch (error) { /* noop */ } sigma = null }
        graph = buildGraphology(kg)
        layout(graph)
        sigma = new deps.Sigma(graph, container, settings())
        bindEvents()
        observeResize()
        fit()
      }

      function destroy() {
        disposed = true
        if (resizeObserver !== null) { try { resizeObserver.disconnect() } catch (error) { /* noop */ } resizeObserver = null }
        if (sigma !== null) { try { sigma.kill() } catch (error) { /* noop */ } sigma = null }
        graph = null
        hovered = null
        pinned = null
      }

      return { render, fit, destroy }
    }

    const KG_ENGINE_REGISTRY = { sigma: createSigmaEngine }

    // ---------------------------------------------------------------------------
    // Styles
    // ---------------------------------------------------------------------------
    const styles = h('style', null, `
      .dsw-kgv-canvas { position: absolute; inset: 0; overflow: hidden; }
      .dsw-kgv-canvas-frame { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
      .dsw-kgv-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
        padding: 24px; text-align: center; font-size: 13px; color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-base); }
      .dsw-kgv-badge { position: absolute; top: 10px; left: 10px; font-size: 12px; line-height: 20px;
        padding: 0 8px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); z-index: 1; }
      .dsw-kgv-legend { position: absolute; bottom: 10px; left: 10px; display: flex; gap: 12px;
        font-size: 12px; line-height: 20px; color: var(--dsw-alias-label-secondary);
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        padding: 4px 10px; border-radius: 8px; z-index: 1; }
      .dsw-kgv-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
      .dsw-kgv-legend-dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
      .dsw-kgv-selected { position: absolute; top: 10px; right: 10px; max-width: 260px;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 8px 10px; font-size: 12px; color: var(--dsw-alias-label-primary);
        z-index: 1; box-shadow: 0 2px 12px rgba(0,0,0,0.14); }
      .dsw-kgv-selected-title { font-weight: 600; margin-bottom: 4px; word-break: break-word; }
      .dsw-kgv-selected-kind { color: var(--dsw-alias-label-secondary); margin-bottom: 6px; }
      .dsw-kgv-selected-prop { color: var(--dsw-alias-label-secondary); margin-bottom: 2px; word-break: break-word; }
      .dsw-kgv-selected-hint { color: var(--dsw-alias-label-secondary); margin-top: 6px; opacity: 0.75; }
      .dsw-kgv-field { margin-bottom: 12px; }
      .dsw-kgv-label { display: block; font-size: 12px; color: var(--dsw-alias-label-secondary); margin-bottom: 4px; }
      .dsw-kgv-input, .dsw-kgv-select { width: 100%; box-sizing: border-box; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
        font-size: 13px; line-height: 20px; padding: 4px 8px; }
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
    `)

    // ---------------------------------------------------------------------------
    // React components
    // ---------------------------------------------------------------------------
    function KnowledgeGraphCanvas({ record, status, onChange, plaza, providerId }) {
      const hostRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const kgRef = React.useRef(null)
      const [load, setLoad] = React.useState({ state: 'idle' })
      const [selected, setSelected] = React.useState(null)

      const data = record ?? {}
      const url = typeof data.url === 'string' && data.url.trim() !== '' ? data.url.trim() : DEFAULT_RDF_URL

      // Create the engine once; the engine is behind the KnowledgeGraphEngine
      // interface, so the component never references sigma.js directly.
      React.useEffect(() => {
        if (hostRef.current === null) return
        const engine = KG_ENGINE_REGISTRY.sigma(hostRef.current, {
          onNodeClick: (id) => {
            if (id === null || id === undefined) { setSelected(null); return }
            const kg = kgRef.current
            const node = kg && Array.isArray(kg.nodes) ? kg.nodes.find((n) => n.id === id) : null
            setSelected(node ?? { id, label: id, kind: 'resource', props: [] })
          },
          onStageClick: () => setSelected(null),
        })
        engineRef.current = engine
        return () => {
          try { engine.destroy() } catch (error) { /* noop */ }
          engineRef.current = null
        }
      }, [])

      // Fetch + parse + render whenever the persisted source URL changes.
      React.useEffect(() => {
        const engine = engineRef.current
        if (engine === null || hostRef.current === null) return
        let cancelled = false
        setLoad({ state: 'loading' })
        fetchRdf(url, data.format ?? 'auto')
          .then(async (kg) => {
            if (cancelled) return
            kgRef.current = kg
            setSelected(null)
            if (kg.nodes.length === 0) {
              setLoad({ state: 'ready', stats: kg.stats })
              return
            }
            await engine.render(kg)
            if (cancelled) return
            setLoad({ state: 'ready', stats: kg.stats })
            // On the first auto-load (no persisted source) persist the summary so
            // Extract corpora works immediately; otherwise the editor owns it.
            if (!(typeof data.url === 'string' && data.url.trim() !== '')) {
              onChange({
                url,
                format: data.format ?? 'auto',
                stats: kg.stats,
                entities: kg.entities,
                relations: kg.relations,
                loadedAt: Date.now(),
              })
            }
          })
          .catch((error) => {
            if (cancelled) return
            setLoad({ state: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => { cancelled = true }
      }, [url])

      // Re-render the graph when the theme flips (dark/light) so node/edge/label
      // colors always match the active background.
      React.useEffect(() => {
        if (typeof window.MutationObserver !== 'function' || !document.body) return
        const observer = new window.MutationObserver(() => {
          const engine = engineRef.current
          const kg = kgRef.current
          if (engine !== null && kg !== null) void engine.render(kg)
        })
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
        return () => observer.disconnect()
      }, [])

      const palette = {
        brand: readToken('--dsw-alias-brand-primary', '#247bbf'),
        blank: readToken('--dsw-alias-state-warn-primary', '#d97706'),
      }

      return h('div', { className: 'dsw-kgv-canvas' },
        styles,
        h('div', { ref: hostRef, className: 'dsw-kgv-canvas-frame' }),
        load.state === 'loading' ? h('div', { className: 'dsw-kgv-state' }, en.loading) : null,
        load.state === 'error'
          ? h('div', { className: 'dsw-kgv-state' }, `${en.loadError}: ${load.message}`)
          : null,
        load.state === 'ready' && load.stats && load.stats.nodeCount === 0
          ? h('div', { className: 'dsw-kgv-state' }, en.empty)
          : null,
        load.state === 'ready' && load.stats && load.stats.nodeCount > 0
          ? h('div', { className: 'dsw-kgv-badge' }, en.nodesEdges(load.stats.nodeCount, load.stats.edgeCount))
          : null,
        load.state === 'ready' && load.stats && load.stats.nodeCount > 0
          ? h('div', { className: 'dsw-kgv-legend' },
              h('span', { className: 'dsw-kgv-legend-item' },
                h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.brand } }), en.legendResource),
              h('span', { className: 'dsw-kgv-legend-item' },
                h('span', { className: 'dsw-kgv-legend-dot', style: { background: palette.blank } }), en.legendBlank))
          : null,
        selected !== null
          ? h('div', { className: 'dsw-kgv-selected' },
              h('div', { className: 'dsw-kgv-selected-title' }, selected.label || selected.id),
              h('div', { className: 'dsw-kgv-selected-kind' }, selected.kind === 'blank' ? en.legendBlank : en.legendResource),
              (selected.props ?? []).length > 0
                ? h('div', { className: 'dsw-kgv-selected-kind' }, en.propsLabel)
                : null,
              (selected.props ?? []).slice(0, 5).map((prop, i) =>
                h('div', { className: 'dsw-kgv-selected-prop', key: i }, `${prop.label}: ${prop.value}`)),
              h('div', { className: 'dsw-kgv-selected-hint' }, en.selectedHint))
          : null,
      )
    }

    function KnowledgeGraphEditor({ record, status, onChange, plaza, providerId }) {
      const data = record ?? {}
      const [url, setUrl] = React.useState(typeof data.url === 'string' ? data.url : DEFAULT_RDF_URL)
      const [format, setFormat] = React.useState(data.format ?? 'auto')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [corpora, setCorpora] = React.useState(null)

      const patch = (partial) => onChange({ ...data, ...partial })

      const load = () => {
        const target = (url || '').trim() || DEFAULT_RDF_URL
        setError(null)
        setBusy(true)
        fetchRdf(target, format)
          .then((kg) => {
            patch({
              url: target,
              format,
              stats: kg.stats,
              entities: kg.entities,
              relations: kg.relations,
              loadedAt: Date.now(),
            })
            setBusy(false)
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : String(err))
            setBusy(false)
          })
      }

      const extract = () => {
        setError(null)
        plaza.transform(providerId, data)
          .then((result) => setCorpora(result.text))
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      }

      const stats = data.stats ?? null

      return h('div', null,
        styles,
        status === 'error' ? h('div', { className: 'dsw-kgv-hint' }, en.errorHint) : null,
        h('div', { className: 'dsw-kgv-field' },
          h('label', { className: 'dsw-kgv-label' }, en.sourceLabel),
          h('input', {
            type: 'url', className: 'dsw-kgv-input', value: url, placeholder: 'https://…/graph.ttl',
            onChange: (event) => setUrl(event.target.value),
          }),
        ),
        h('div', { className: 'dsw-kgv-field' },
          h('label', { className: 'dsw-kgv-label' }, en.formatLabel),
          h('select', {
            className: 'dsw-kgv-select', value: format,
            onChange: (event) => setFormat(event.target.value),
          },
            FORMATS.map((option) => h('option', { key: option.value, value: option.value }, option.label))),
        ),
        h('div', { className: 'dsw-kgv-field' },
          h('button', { type: 'button', className: 'dsw-kgv-button', disabled: busy, onClick: load },
            busy ? en.loadingAction : en.load),
        ),
        error !== null ? h('div', { className: 'dsw-kgv-hint dsw-kgv-hint-error' }, `${en.loadFailed}: ${error}`) : null,
        h('div', { className: 'dsw-kgv-stats' },
          h('span', { className: 'dsw-kgv-label' }, en.summaryLabel),
          h('div', { className: 'dsw-kgv-stats-box' },
            stats === null
              ? en.noSummary
              : [
                  en.nodesEdges(stats.nodeCount, stats.edgeCount),
                  `${en.entitiesLabel}: ${(data.entities ?? []).length}`,
                  `${en.relationsLabel}: ${(data.relations ?? []).length}`,
                  `${en.literalsLabel}: ${stats.literalCount ?? 0}`,
                ].join(' · '))),
        h('div', { className: 'dsw-kgv-corpora' },
          h('span', { className: 'dsw-kgv-label' }, en.corporaLabel),
          h('textarea', { className: 'dsw-kgv-corpora-box', readOnly: true, value: corpora ?? '', placeholder: en.corporaPlaceholder }),
        ),
        h('button', { type: 'button', className: 'dsw-kgv-button', onClick: extract }, en.extract),
      )
    }

    // ---------------------------------------------------------------------------
    // Registration
    // ---------------------------------------------------------------------------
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
