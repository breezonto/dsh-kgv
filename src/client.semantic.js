/**
 * dsh-kgv — `client.semantic.js` (package-local chunk).
 *
 * Graph summarization, subgraph selection, and semantic Level-of-Detail (LOD)
 * management. Pure functions: given a `KnowledgeGraph` + `Ontology` + a
 * `viewState`, they produce a renderable `view` (nodes + edges + metadata).
 * No DOM, no layout coordinates, no mutation of the source graph.
 *
 * The three LODs:
 *   overview — classes + hierarchy + class↔class aggregated relationships;
 *   class    — one class, its instances, intra-instance edges, and boundary
 *              relationships to neighbouring classes (focus + context);
 *   entity   — one entity and its 1-hop neighbourhood with progressive
 *              expansion of ghost neighbours (focus + context).
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  chunk: 'client.semantic.js',
  factory(require) {
    const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
    const RDFS_SUBCLASS_OF = 'http://www.w3.org/2000/01/rdf-schema#subClassOf'
    const DEFAULT_MAX_NODES = 400
    const DEFAULT_HOPS = 2
    const MAX_HOPS = 6
    // Cap the persisted ontology summary so very large ontologies (e.g. NCIt,
    // ~300k classes) do not produce a multi-megabyte record or a slow sort.
    const MAX_SUMMARY_CLASSES = 1000

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------
    function labelOf(ontology, id) {
      if (ontology.labels.has(id)) return ontology.labels.get(id)
      const node = ontology.nodeById.get(id)
      if (node !== undefined && typeof node.label === 'string' && node.label !== '') return node.label
      return typeof id === 'string' ? id : String(id ?? '')
    }

    /**
     * The entity's identifier name — the compact IRI / local name — rather than
     * an rdfs:label. Used for the graph node labels so the node shows the entity
     * name defined in the data's identifiers, not a (possibly verbose) label.
     */
    function nameOf(ontology, id) {
      const node = ontology.nodeById.get(id)
      if (node !== undefined && typeof node.label === 'string' && node.label !== '') return node.label
      return typeof id === 'string' ? id : String(id ?? '')
    }

    /** All instances of a class and its subclasses (transitive membership). */
    function allInstancesOf(ontology, classId) {
      const classes = new Set([classId])
      const stack = [classId]
      while (stack.length > 0) {
        const current = stack.pop()
        const subs = ontology.superclassOf.get(current)
        if (subs !== undefined) for (const s of subs) if (!classes.has(s)) { classes.add(s); stack.push(s) }
      }
      const out = new Set()
      for (const c of classes) {
        const members = ontology.instancesOf.get(c)
        if (members !== undefined) for (const m of members) out.add(m)
      }
      return out
    }

    function nodeKind(ontology, id) {
      if (ontology.classIds.has(id)) return 'class'
      const node = ontology.nodeById.get(id)
      return node !== undefined && node.kind === 'blank' ? 'blank' : 'resource'
    }

    function classNode(ontology, id, options = {}) {
      const memberCount = ontology.instancesOf.get(id)?.size ?? 0
      const label = `${nameOf(ontology, id)} (${memberCount})`
      return {
        id, label, kind: 'class', memberCount,
        isFocus: options.isFocus === true,
        context: options.context === true,
      }
    }

    function entityNode(ontology, id, options = {}) {
      return {
        id, label: nameOf(ontology, id), kind: nodeKind(ontology, id),
        isFocus: options.isFocus === true,
        context: options.context === true,
      }
    }

    function ghostNode(ontology, id) {
      return { id, label: nameOf(ontology, id), kind: 'ghost', ghost: true }
    }

    function edge(id, source, target, kind, options = {}) {
      return { id, source, target, kind, ...(options.label !== undefined ? { label: options.label } : {}), ...(options.predicate !== undefined ? { predicate: options.predicate } : {}), ...(options.count !== undefined ? { count: options.count } : {}) }
    }

    function directEdge(raw) {
      return edge(raw.id, raw.source, raw.target, 'direct', { label: raw.label, predicate: raw.predicate })
    }

    function aggregateEdge(source, target, label, predicate, count) {
      return edge(`agg:${source}\u0000${predicate}\u0000${target}`, source, target, 'aggregate', { label: `${label} ×${count}`, predicate, count })
    }

    function hierarchyEdge(source, target) {
      return edge(`sub:${source}\u0000${target}`, source, target, 'hierarchy', { label: 'subClassOf', predicate: RDFS_SUBCLASS_OF })
    }

    function typeEdge(instance, cls) {
      return edge(`type:${instance}\u0000${cls}`, instance, cls, 'type', { label: 'type', predicate: RDF_TYPE })
    }

    /** Collapse parallel `direct` edges between the same node pair into one
     * edge so overlapping lines do not stack into an unreadable clump (RDF
     * multigraphs commonly have several predicates between one pair). The
     * merged edge keeps the first predicate as `label` and records `count`.
     * Non-direct edges (aggregate/hierarchy/type) pass through untouched. */
    function mergeParallelEdges(edges) {
      const pairIndex = new Map()
      const out = []
      for (const e of edges) {
        if (e.kind !== 'direct') { out.push(e); continue }
        const a = e.source <= e.target ? e.source : e.target
        const b = e.source <= e.target ? e.target : e.source
        const key = `${a}\u0000${b}`
        const index = pairIndex.get(key)
        if (index === undefined) {
          pairIndex.set(key, out.length)
          out.push({ ...e, count: 1 })
        } else {
          out[index].count += 1
        }
      }
      return out
    }

    function finalizeView(nodes, edges, level, focusId, kg, options) {
      edges = mergeParallelEdges(edges)
      const maxNodes = Number.isFinite(options.maxNodes) && options.maxNodes > 0
        ? options.maxNodes
        : DEFAULT_MAX_NODES
      const totalNodes = kg.nodes?.length ?? 0
      const totalEdges = kg.edges?.length ?? 0

      let nodeList = [...nodes.values()]
      let truncated = false
      if (nodeList.length > maxNodes) {
        truncated = true
        const degree = new Map()
        for (const e of edges) {
          degree.set(e.source, (degree.get(e.source) || 0) + 1)
          degree.set(e.target, (degree.get(e.target) || 0) + 1)
        }
        const keep = new Set()
        if (focusId !== null && nodes.has(focusId)) keep.add(focusId)
        const ranked = nodeList
          .filter((n) => n.id !== focusId)
          .sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0))
        let budget = maxNodes - keep.size
        for (const n of ranked) {
          if (budget <= 0) break
          keep.add(n.id)
          budget -= 1
        }
        nodeList = nodeList.filter((n) => keep.has(n.id))
      }

      const kept = new Set(nodeList.map((n) => n.id))
      const edgeList = edges.filter((e) => kept.has(e.source) && kept.has(e.target))

      return {
        nodes: nodeList,
        edges: edgeList,
        meta: {
          level,
          focusId,
          counts: { nodes: nodeList.length, edges: edgeList.length, totalNodes, totalEdges },
          truncated,
        },
      }
    }

    // ---------------------------------------------------------------------
    // LOD 0 — raw fallback (no ontology): show the graph as-is
    // ---------------------------------------------------------------------
    function rawView(kg, ontology, state, options) {
      const nodes = new Map()
      for (const n of kg.nodes ?? []) {
        nodes.set(n.id, entityNode(ontology, n.id))
      }
      const edges = (kg.edges ?? [])
        .filter((e) => e.predicate !== RDF_TYPE)
        .map(directEdge)
      const view = finalizeView(nodes, edges, 'overview', null, kg, options)
      return { ...view, meta: { ...view.meta, rawFallback: true } }
    }

    // ---------------------------------------------------------------------
    // LOD 0 — overview: classes + hierarchy + aggregated class relationships
    // ---------------------------------------------------------------------
    function overviewView(kg, ontology, state, options) {
      if (!(ontology.stats.classCount > 0)) return rawView(kg, ontology, state, options)

      const nodes = new Map()
      for (const classId of ontology.classIds) nodes.set(classId, classNode(ontology, classId))

      const edges = []
      for (const [sub, supers] of ontology.subclassOf) {
        for (const sup of supers) edges.push(hierarchyEdge(sub, sup))
      }

      // Aggregate instance→instance edges into class→class edges.
      const aggregates = new Map()
      for (const raw of kg.edges ?? []) {
        const cs = ontology.classOf.get(raw.source)
        const ct = ontology.classOf.get(raw.target)
        if (cs === undefined || ct === undefined || cs === ct) continue
        const key = `${cs}\u0000${raw.predicate}\u0000${ct}`
        if (!aggregates.has(key)) aggregates.set(key, { cs, ct, predicate: raw.predicate, label: raw.label, count: 0 })
        aggregates.get(key).count += 1
      }
      for (const agg of aggregates.values()) {
        edges.push(aggregateEdge(agg.cs, agg.ct, agg.label, agg.predicate, agg.count))
      }

      const view = finalizeView(nodes, edges, 'overview', null, kg, options)
      return { ...view, meta: { ...view.meta, breadcrumb: [{ id: null, label: 'Overview', level: 'overview' }] } }
    }

    // ---------------------------------------------------------------------
    // LOD 1 — class: instances + intra-instance edges + context
    // ---------------------------------------------------------------------
    function classView(kg, ontology, state, options) {
      const focus = state.focusId
      if (!ontology.classIds.has(focus)) return rawView(kg, ontology, state, options)

      const members = allInstancesOf(ontology, focus)
      const nodes = new Map()
      const edges = []

      nodes.set(focus, classNode(ontology, focus, { isFocus: true }))

      // Context classes: direct superclasses + subclasses.
      for (const sup of ontology.subclassOf.get(focus) ?? []) {
        if (!nodes.has(sup)) nodes.set(sup, classNode(ontology, sup, { context: true }))
        edges.push(hierarchyEdge(focus, sup))
      }
      for (const sub of ontology.superclassOf.get(focus) ?? []) {
        if (!nodes.has(sub)) nodes.set(sub, classNode(ontology, sub, { context: true }))
        edges.push(hierarchyEdge(sub, focus))
      }

      // Instances + type edges.
      for (const m of members) nodes.set(m, entityNode(ontology, m))
      for (const m of members) {
        const cls = ontology.classOf.get(m)
        if (cls !== undefined && nodes.has(cls)) edges.push(typeEdge(m, cls))
      }

      // Intra-instance edges.
      for (const raw of kg.edges ?? []) {
        if (members.has(raw.source) && members.has(raw.target)) edges.push(directEdge(raw))
      }

      // Boundary relationships to other classes (focus + context).
      const boundary = new Map()
      for (const raw of kg.edges ?? []) {
        const sIn = members.has(raw.source)
        const tIn = members.has(raw.target)
        if (sIn === tIn) continue
        const other = sIn ? raw.target : raw.source
        const cls = ontology.classOf.get(other)
        if (cls === undefined || cls === focus) continue
        const key = `${cls}\u0000${raw.predicate}`
        if (!boundary.has(key)) boundary.set(key, { cls, predicate: raw.predicate, label: raw.label, count: 0 })
        boundary.get(key).count += 1
      }
      for (const b of boundary.values()) {
        if (!nodes.has(b.cls)) nodes.set(b.cls, classNode(ontology, b.cls, { context: true }))
        edges.push(aggregateEdge(focus, b.cls, b.label, b.predicate, b.count))
      }

      return finalizeView(nodes, edges, 'class', focus, kg, options)
    }

    // ---------------------------------------------------------------------
    // LOD 2 — entity: 1-hop neighbourhood + progressive expansion
    // ---------------------------------------------------------------------
    function entityView(kg, ontology, state, options) {
      const focus = state.focusId
      const maxHops = Math.max(1, Math.min(MAX_HOPS, state.maxHops ?? DEFAULT_HOPS))

      // Adjacency over object-relationship edges (rdf:type is a schema edge,
      // rendered as a type edge to a class node, not traversed).
      const adjacency = new Map()
      const addNeighbour = (a, b) => {
        if (!adjacency.has(a)) adjacency.set(a, new Set())
        adjacency.get(a).add(b)
      }
      for (const raw of kg.edges ?? []) {
        if (raw.predicate === RDF_TYPE) continue
        addNeighbour(raw.source, raw.target)
        addNeighbour(raw.target, raw.source)
      }

      // Breadth-first expansion out to `maxHops`.
      const dist = new Map([[focus, 0]])
      const queue = [focus]
      while (queue.length > 0) {
        const current = queue.shift()
        const d = dist.get(current)
        if (d >= maxHops) continue
        for (const nb of adjacency.get(current) ?? []) {
          if (!dist.has(nb)) { dist.set(nb, d + 1); queue.push(nb) }
        }
      }
      const shown = new Set()
      const ghosts = new Set()
      for (const [id, d] of dist) if (d <= maxHops) shown.add(id)
      for (const [id, d] of dist) {
        if (d !== maxHops) continue
        for (const nb of adjacency.get(id) ?? []) if (!dist.has(nb)) ghosts.add(nb)
      }
      const visible = new Set(shown)
      for (const g of ghosts) visible.add(g)

      const nodes = new Map()
      for (const id of shown) nodes.set(id, entityNode(ontology, id, { isFocus: id === focus }))
      for (const g of ghosts) if (!shown.has(g)) nodes.set(g, ghostNode(ontology, g))

      const edges = []
      for (const raw of kg.edges ?? []) {
        if (raw.predicate === RDF_TYPE) continue
        const s = shown.has(raw.source)
        const t = shown.has(raw.target)
        if ((s || t) && visible.has(raw.source) && visible.has(raw.target)) edges.push(directEdge(raw))
      }

      // Class context for shown entities.
      for (const id of shown) {
        const cls = ontology.classOf.get(id)
        if (cls !== undefined) {
          if (!nodes.has(cls)) nodes.set(cls, classNode(ontology, cls, { context: true }))
          edges.push(typeEdge(id, cls))
        }
      }

      return finalizeView(nodes, edges, 'entity', focus, kg, options)
    }

    // ---------------------------------------------------------------------
    // Filtering
    // ---------------------------------------------------------------------
    function applyFilter(view, filter, ontology) {
      const classes = new Set(filter?.classes ?? [])
      const relations = new Set(filter?.relations ?? [])
      const text = String(filter?.text ?? '').trim().toLowerCase()
      if (classes.size === 0 && relations.size === 0 && text === '') return view

      const nodes = view.nodes.filter((n) => {
        if (text !== '' && !String(n.label ?? '').toLowerCase().includes(text)) return false
        if (classes.size > 0) {
          if (n.kind === 'class') { if (!classes.has(n.id)) return false }
          else if (n.kind !== 'ghost') {
            const cls = ontology.classOf.get(n.id)
            if (cls === undefined || !classes.has(cls)) return false
          }
        }
        return true
      })
      const ids = new Set(nodes.map((n) => n.id))
      const edges = view.edges.filter((e) => {
        if (!ids.has(e.source) || !ids.has(e.target)) return false
        if (relations.size > 0 && e.predicate !== undefined && !relations.has(e.predicate)) return false
        return true
      })
      return { ...view, nodes, edges, meta: { ...view.meta, counts: { ...view.meta.counts, nodes: nodes.length, edges: edges.length } } }
    }

    // ---------------------------------------------------------------------
    // Public selection + navigation API
    // ---------------------------------------------------------------------
    function selectView(kg, ontology, state, options = {}) {
      let view
      if (state.level === 'class') view = classView(kg, ontology, state, options)
      else if (state.level === 'entity') view = entityView(kg, ontology, state, options)
      else view = overviewView(kg, ontology, state, options)

      view = applyFilter(view, state.filter, ontology)

      const crumbs = [{ id: null, label: 'Overview', level: 'overview' }]
      if (state.level === 'class' && state.focusId) {
        crumbs.push({ id: state.focusId, label: nameOf(ontology, state.focusId), level: 'class' })
      } else if (state.level === 'entity' && state.focusId) {
        const cls = ontology.classOf.get(state.focusId)
        if (cls !== undefined) crumbs.push({ id: cls, label: nameOf(ontology, cls), level: 'class' })
        crumbs.push({ id: state.focusId, label: nameOf(ontology, state.focusId), level: 'entity' })
      }
      view.meta.breadcrumb = crumbs
      return view
    }

    /** Decide the next viewState after a node is clicked. */
    function advanceFocus(kg, ontology, state, node) {
      if (node === null || node === undefined) return state
      const filter = state.filter ?? {}
      if (node.kind === 'class') return { level: 'class', focusId: node.id, maxHops: DEFAULT_HOPS, filter }
      if (node.kind === 'ghost') return { ...state, maxHops: Math.min(MAX_HOPS, (state.maxHops ?? DEFAULT_HOPS) + 1) }
      if (node.kind === 'resource' || node.kind === 'blank') return { level: 'entity', focusId: node.id, maxHops: DEFAULT_HOPS, filter }
      return state
    }

    /** Move one LOD up (entity → class → overview). */
    function goUp(kg, ontology, state) {
      const filter = state.filter ?? {}
      if (state.level === 'entity') {
        const cls = ontology.classOf.get(state.focusId)
        if (cls !== undefined) return { level: 'class', focusId: cls, maxHops: DEFAULT_HOPS, filter }
        return { level: 'overview', focusId: null, maxHops: DEFAULT_HOPS, filter }
      }
      if (state.level === 'class') return { level: 'overview', focusId: null, maxHops: DEFAULT_HOPS, filter }
      return state
    }

    /** Editor-facing ontology summary (classes with member counts). */
    function ontologySummary(ontology) {
      const classes = [...ontology.classIds]
        .map((id) => ({
          id,
          label: labelOf(ontology, id),
          memberCount: ontology.instancesOf.get(id)?.size ?? 0,
          subclassCount: ontology.superclassOf.get(id)?.size ?? 0,
        }))
        .sort((a, b) => b.memberCount - a.memberCount || a.label.localeCompare(b.label))
      return {
        stats: ontology.stats,
        classes: classes.slice(0, MAX_SUMMARY_CLASSES),
        // Keep the true totals in `stats`; `truncatedClasses` marks that the
        // persisted `classes` list is a subset of a much larger ontology.
        truncatedClasses: classes.length > MAX_SUMMARY_CLASSES,
      }
    }

    /**
     * List the relationships (object-property triples) between a set of
     * selected nodes, grouped by unordered node pair. Used by the multi-select
     * relationship card. `rdf:type` schema edges are excluded.
     * @returns { pairs: [{ a, b, count, relations: [{ predicate, label, source, target }] }], total }
     */
    function relationshipsBetween(kg, ontology, selectedIds) {
      const selected = new Set((selectedIds ?? []).filter((id) => typeof id === 'string'))
      const pairs = new Map()
      for (const edge of kg.edges ?? []) {
        if (edge.predicate === RDF_TYPE) continue
        if (!selected.has(edge.source) || !selected.has(edge.target)) continue
        const a = edge.source <= edge.target ? edge.source : edge.target
        const b = edge.source <= edge.target ? edge.target : edge.source
        const key = `${a}\u0000${b}`
        let pair = pairs.get(key)
        if (pair === undefined) {
          pair = { a, b, relations: [] }
          pairs.set(key, pair)
        }
        pair.relations.push({ predicate: edge.predicate, label: edge.label, source: edge.source, target: edge.target })
      }
      const list = [...pairs.values()].map((pair) => ({ ...pair, count: pair.relations.length }))
      list.sort((x, y) => y.count - x.count || labelOf(ontology, x.a).localeCompare(labelOf(ontology, y.a)))
      return { pairs: list, total: list.reduce((n, p) => n + p.count, 0) }
    }

    return {
      DEFAULT_MAX_NODES,
      DEFAULT_HOPS,
      MAX_HOPS,
      selectView,
      overviewView,
      classView,
      entityView,
      rawView,
      applyFilter,
      advanceFocus,
      goUp,
      breadcrumb: (kg, ontology, state) => selectView(kg, ontology, state).meta.breadcrumb,
      ontologySummary,
      relationshipsBetween,
      labelOf,
      nameOf,
    }
  },
})
