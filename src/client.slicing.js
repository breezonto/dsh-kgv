/**
 * dsh-kgv — `client.slicing.js` (package-local chunk).
 *
 * The multi-resolution graph slicing engine. Each slicing strategy is an
 * independent, composable pure function that turns a `KnowledgeGraph` +
 * `Ontology` + a `request` into a renderable `SliceView`
 * (`{ nodes, edges, meta }`, the same shape the LOD layer produces), so the
 * sigma.js engine renders it without any special casing.
 *
 * Strategies (all pure, no DOM, no dynamic `import()`, no mutation of `kg`):
 *   semantic    — filter + group entities by class / predicate / namespace /
 *                 named graph;
 *   structural  — entity-centred neighbourhood with traversal depth, a node
 *                 budget, and per-predicate expansion limits;
 *   summarize   — hierarchical summarization by semantic (type) and structural
 *                 (predicate-signature) signatures;
 *   sparql      — query-based slicing via a SPARQL SELECT subset (basic graph
 *                 patterns, FILTER regex/equality, LIMIT/OFFSET);
 *   shacl       — extract subgraphs from SHACL shape definitions (targets +
 *                 property paths);
 *   owl         — OWL-aware units: logical axioms and restrictions rendered as
 *                 semantic units rather than fragmented reification triples.
 *
 * Aggregated "cluster" nodes carry `members` + `hiddenCount`; `expandSlice`
 * reveals those members in place so interactive expansion preserves the rest of
 * the view (the entry re-renders with position seeding).
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  chunk: 'client.slicing.js',
  factory(require) {
    // ---------------------------------------------------------------------
    // Vocabulary
    // ---------------------------------------------------------------------
    const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
    const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
    const OWL = 'http://www.w3.org/2002/07/owl#'
    const XSD = 'http://www.w3.org/2001/XMLSchema#'
    const SH = 'http://www.w3.org/ns/shacl#'
    const RDF_TYPE = `${RDF}type`
    const RDFS_SUBCLASS_OF = `${RDFS}subClassOf`

    // Built-in prefix table for SPARQL prefixed-name resolution (kept in sync
    // with the PREFIXES table in client.rdf.js for the common namespaces).
    const PREFIXES = [
      ['rdf', RDF],
      ['rdfs', RDFS],
      ['owl', OWL],
      ['xsd', XSD],
      ['sh', SH],
      ['foaf', 'http://xmlns.com/foaf/0.1/'],
      ['dc', 'http://purl.org/dc/elements/1.1/'],
      ['dct', 'http://purl.org/dc/terms/'],
      ['schema', 'http://schema.org/'],
      ['vcard', 'http://www.w3.org/2006/vcard/ns#'],
      ['skos', 'http://www.w3.org/2004/02/skos/core#'],
    ]
    const PREFIX_ENTRIES = PREFIXES.map(([prefix, ns]) => ({ prefix, ns })).sort((a, b) => b.ns.length - a.ns.length)

    // Meta terms that declare a resource to be schema vocabulary, not a domain
    // instance — excluded from type signatures.
    const META_TYPES = new Set([
      `${RDFS}Class`, `${OWL}Class`, `${RDF}Property`,
      `${OWL}ObjectProperty`, `${OWL}DatatypeProperty`, `${OWL}AnnotationProperty`,
      `${OWL}Restriction`, `${SH}NodeShape`, `${SH}PropertyShape`,
    ])

    const OWL_CLASS_AXIOMS = new Set([
      `${OWL}equivalentClass`, `${OWL}disjointWith`, `${OWL}complementOf`,
    ])
    const OWL_PROPERTY_AXIOMS = new Set([
      `${OWL}equivalentProperty`, `${OWL}inverseOf`,
    ])
    const OWL_RESTRICTION_KINDS = new Set([
      `${OWL}someValuesFrom`, `${OWL}allValuesFrom`, `${OWL}hasValue`,
      `${OWL}cardinality`, `${OWL}minCardinality`, `${OWL}maxCardinality`,
      `${OWL}minQualifiedCardinality`, `${OWL}maxQualifiedCardinality`,
      `${OWL}qualifiedCardinality`,
    ])

    // Schema/axiom predicates that describe the vocabulary itself rather than
    // ABox object relationships. Excluded from entity-level slicing traversal
    // and induced subgraphs (rdf:type, subClassOf/domain/range, OWL axioms).
    const SCHEMA_PREDICATES = new Set([
      RDF_TYPE,
      RDFS_SUBCLASS_OF,
      `${RDFS}subPropertyOf`, `${RDFS}domain`, `${RDFS}range`,
      `${OWL}intersectionOf`, `${OWL}unionOf`, `${OWL}onProperty`, `${OWL}propertyChainAxiom`,
      ...OWL_CLASS_AXIOMS,
      ...OWL_PROPERTY_AXIOMS,
      ...OWL_RESTRICTION_KINDS,
    ])

    const DEFAULT_MAX_NODES = 400
    const MAX_CLUSTER_MEMBERS = 500

    // ---------------------------------------------------------------------
    // Small helpers
    // ---------------------------------------------------------------------
    function clampInt(value, min, max, fallback) {
      const n = Number.parseInt(value, 10)
      if (!Number.isFinite(n)) return fallback
      return Math.max(min, Math.min(max, n))
    }

    function labelOf(ontology, id) {
      if (ontology.labels.has(id)) return ontology.labels.get(id)
      const node = ontology.nodeById.get(id)
      if (node !== undefined && typeof node.label === 'string' && node.label !== '') return node.label
      return typeof id === 'string' ? id : String(id ?? '')
    }

    /** The compact entity name (identifier-derived, like the LOD graph labels). */
    function nameOf(ontology, id) {
      const node = ontology.nodeById.get(id)
      if (node !== undefined && typeof node.label === 'string' && node.label !== '') return node.label
      return typeof id === 'string' ? id : String(id ?? '')
    }

    function nodeKind(ontology, id) {
      if (ontology.classIds.has(id)) return 'class'
      const node = ontology.nodeById.get(id)
      return node !== undefined && node.kind === 'blank' ? 'blank' : 'resource'
    }

    function namespaceOf(iri) {
      if (typeof iri !== 'string' || iri === '') return ''
      const hash = iri.lastIndexOf('#')
      const slash = iri.lastIndexOf('/')
      const cut = Math.max(hash, slash)
      return cut < 0 ? '' : iri.slice(0, cut + 1)
    }

    /** Resolve a prefixed name (`foaf:knows`) to an IRI, or null when unknown. */
    function resolvePrefixed(name) {
      if (typeof name !== 'string' || name === '') return null
      const idx = name.indexOf(':')
      if (idx < 0) return null
      const prefix = name.slice(0, idx)
      const local = name.slice(idx + 1)
      const entry = PREFIX_ENTRIES.find((e) => e.prefix === prefix)
      return entry !== undefined ? entry.ns + local : null
    }

    function compactName(iri) {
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

    function isMetaType(id) { return META_TYPES.has(id) }

    function transitiveInstances(ontology, classId) {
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

    // ---------------------------------------------------------------------
    // Node / edge builders (kept compatible with client.semantic.js kinds)
    // ---------------------------------------------------------------------
    function edge(id, source, target, kind, options = {}) {
      return {
        id, source, target, kind,
        ...(options.label !== undefined ? { label: options.label } : {}),
        ...(options.predicate !== undefined ? { predicate: options.predicate } : {}),
        ...(options.count !== undefined ? { count: options.count } : {}),
      }
    }

    function directEdge(raw) {
      return edge(raw.id, raw.source, raw.target, 'direct', { label: raw.label, predicate: raw.predicate })
    }

    function aggregateEdge(source, target, label, predicate, count) {
      return edge(`agg:${source}\u0000${predicate}\u0000${target}`, source, target, 'aggregate', { label: `${label} ×${count}`, predicate, count })
    }

    function typeEdge(instance, cls) {
      return edge(`type:${instance}\u0000${cls}`, instance, cls, 'type', { label: 'type', predicate: RDF_TYPE })
    }

    function axiomEdge(source, target, label, predicate) {
      return edge(`axiom:${source}\u0000${predicate}\u0000${target}`, source, target, 'axiom', { label, predicate })
    }

    function shapeEdge(source, target, label, predicate) {
      return edge(`shape:${source}\u0000${predicate}\u0000${target}`, source, target, 'shape', { label, predicate })
    }

    function entityNode(ontology, id, options = {}) {
      return { id, label: nameOf(ontology, id), kind: nodeKind(ontology, id), isFocus: options.isFocus === true, context: options.context === true }
    }

    function classNode(ontology, id, options = {}) {
      const memberCount = ontology.instancesOf.get(id)?.size ?? 0
      return { id, label: `${nameOf(ontology, id)} (${memberCount})`, kind: 'class', memberCount, isFocus: options.isFocus === true, context: options.context === true }
    }

    /**
     * An expandable aggregate node. `members` are the concrete entity ids it
     * abstracts (capped to MAX_CLUSTER_MEMBERS for display; `hiddenCount` holds
     * the true total and `overflow` the number beyond the cap).
     */
    function clusterNode(id, label, options = {}) {
      const members = Array.isArray(options.members) ? options.members : []
      const hiddenCount = Number.isFinite(options.hiddenCount) ? options.hiddenCount : members.length
      return {
        id,
        label,
        kind: 'cluster',
        hiddenCount,
        members: members.slice(0, MAX_CLUSTER_MEMBERS),
        overflow: Math.max(0, hiddenCount - members.length),
        groupBy: options.groupBy ?? null,
        isFocus: options.isFocus === true,
      }
    }

    // ---------------------------------------------------------------------
    // Finalization (degree-ranked render cap + parallel-edge merge)
    // ---------------------------------------------------------------------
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

    function finalizeView(nodesMap, edges, extraMeta, kg, options) {
      const maxNodes = Number.isFinite(options?.maxNodes) && options.maxNodes > 0 ? options.maxNodes : DEFAULT_MAX_NODES
      const totalNodes = kg?.nodes?.length ?? nodesMap.size
      const totalEdges = kg?.edges?.length ?? edges.length
      let edgeList = mergeParallelEdges(edges)
      let nodeList = [...nodesMap.values()]
      let truncated = false
      if (nodeList.length > maxNodes) {
        truncated = true
        const degree = new Map()
        for (const e of edgeList) {
          degree.set(e.source, (degree.get(e.source) || 0) + 1)
          degree.set(e.target, (degree.get(e.target) || 0) + 1)
        }
        const keep = new Set()
        for (const n of nodeList) if (n.kind === 'cluster' || n.isFocus === true) keep.add(n.id)
        const ranked = nodeList.filter((n) => !keep.has(n.id)).sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0))
        let budget = maxNodes - keep.size
        for (const n of ranked) { if (budget <= 0) break; keep.add(n.id); budget -= 1 }
        nodeList = nodeList.filter((n) => keep.has(n.id))
      }
      const kept = new Set(nodeList.map((n) => n.id))
      edgeList = edgeList.filter((e) => kept.has(e.source) && kept.has(e.target))
      return {
        nodes: nodeList,
        edges: edgeList,
        meta: {
          level: 'slice',
          ...extraMeta,
          counts: { nodes: nodeList.length, edges: edgeList.length, totalNodes, totalEdges },
          truncated,
        },
      }
    }

    function emptyView(kg, options, extraMeta) {
      return finalizeView(new Map(), [], { ...(extraMeta ?? {}) }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Strategy 1 — semantic slicing (filter + group)
    // ---------------------------------------------------------------------
    function semanticSlice(kg, ontology, params, options) {
      const p = params ?? {}
      const classes = new Set((p.classes ?? []).filter((v) => typeof v === 'string' && v !== ''))
      const predicates = new Set((p.predicates ?? []).filter((v) => typeof v === 'string' && v !== ''))
      const namespaces = new Set((p.namespaces ?? []).filter((v) => typeof v === 'string' && v !== ''))
      const namedGraphs = new Set((p.namedGraphs ?? []).filter((v) => typeof v === 'string' && v !== ''))
      const groupBy = p.groupBy ?? null

      const objectEdges = (kg.edges ?? []).filter((e) => !SCHEMA_PREDICATES.has(e.predicate))

      // Per-entity named-graph membership (for `namedGraph` grouping/filtering).
      const graphOf = new Map()
      for (const q of kg.quads ?? []) {
        const g = q.g ?? '(default)'
        for (const ent of [q.s, q.o]) {
          if (q.literal && ent === q.o) continue
          if (!graphOf.has(ent)) graphOf.set(ent, new Set())
          graphOf.get(ent).add(g)
        }
      }

      // Per-entity predicate-usage signature (for `predicate` grouping).
      const predSig = new Map()
      for (const e of objectEdges) {
        if (!predSig.has(e.source)) predSig.set(e.source, new Set())
        predSig.get(e.source).add(e.predicate)
        if (!predSig.has(e.target)) predSig.set(e.target, new Set())
        predSig.get(e.target).add(e.predicate)
      }

      function edgeMatches(e) {
        if (predicates.size > 0 && !predicates.has(e.predicate)) return false
        if (namedGraphs.size > 0 && !namedGraphs.has(e.graph ?? '(default)')) return false
        if (namespaces.size > 0) {
          const ok = namespaces.has(namespaceOf(e.predicate))
            || namespaces.has(namespaceOf(e.source))
            || namespaces.has(namespaceOf(e.target))
          if (!ok) return false
        }
        if (classes.size > 0) {
          const cs = ontology.classOf.get(e.source)
          const ct = ontology.classOf.get(e.target)
          const sOk = classes.has(e.source) || (cs !== undefined && classes.has(cs))
          const tOk = classes.has(e.target) || (ct !== undefined && classes.has(ct))
          if (!sOk && !tOk) return false
        }
        return true
      }

      const filtered = objectEdges.filter(edgeMatches)

      if (groupBy === null || groupBy === undefined) {
        const nodes = new Map()
        const edges = []
        for (const e of filtered) {
          if (!nodes.has(e.source)) nodes.set(e.source, entityNode(ontology, e.source))
          if (!nodes.has(e.target)) nodes.set(e.target, entityNode(ontology, e.target))
          edges.push(directEdge(e))
        }
        return finalizeView(nodes, edges, { strategy: 'semantic', groupBy: null }, kg, options)
      }

      const groupKeyOf = (id) => {
        if (groupBy === 'class') {
          return ontology.classOf.get(id) ?? (ontology.classIds.has(id) ? id : null)
        }
        if (groupBy === 'namespace') {
          const ns = namespaceOf(id)
          return ns === '' ? '(no namespace)' : ns
        }
        if (groupBy === 'namedGraph') {
          const gs = graphOf.get(id)
          if (gs === undefined || gs.size === 0) return '(default)'
          return gs.size === 1 ? [...gs][0] : [...gs].sort().join('|')
        }
        if (groupBy === 'predicate') {
          const sig = predSig.get(id)
          if (sig === undefined || sig.size === 0) return '(no relations)'
          return [...sig].sort().join('|')
        }
        return null
      }

      const groupLabelOf = (key) => {
        if (groupBy === 'class' || groupBy === 'namespace' || groupBy === 'namedGraph') return compactName(key)
        if (groupBy === 'predicate') return key === '(no relations)' ? key : key.split('|').slice(0, 3).map(compactName).join('+')
        return key
      }

      const groups = new Map()
      const entitySet = new Set()
      for (const e of filtered) { entitySet.add(e.source); entitySet.add(e.target) }
      for (const id of entitySet) {
        const key = groupKeyOf(id)
        if (key === null) continue
        if (!groups.has(key)) groups.set(key, { key, members: new Set() })
        groups.get(key).members.add(id)
      }

      const nodes = new Map()
      for (const [key, g] of groups) {
        const memberList = [...g.members]
        if (groupBy === 'class' && ontology.classIds.has(key)) {
          // Reuse the familiar green class node (memberCount) for class groups.
          nodes.set(key, classNode(ontology, key, { context: false }))
        } else {
          const cid = `group:${groupBy}:${key}`
          nodes.set(cid, clusterNode(cid, `${groupLabelOf(key)} (${memberList.length})`, {
            members: memberList,
            groupBy,
          }))
        }
      }

      const groupNodeIdOf = new Map()
      for (const [key, g] of groups) {
        const id = (groupBy === 'class' && ontology.classIds.has(key)) ? key : `group:${groupBy}:${key}`
        for (const m of g.members) groupNodeIdOf.set(m, id)
      }

      const agg = new Map()
      for (const e of filtered) {
        const gs = groupNodeIdOf.get(e.source)
        const gt = groupNodeIdOf.get(e.target)
        if (gs === undefined || gt === undefined || gs === gt) continue
        const k = `${gs}\u0000${e.predicate}\u0000${gt}`
        if (!agg.has(k)) agg.set(k, { gs, gt, predicate: e.predicate, label: e.label, count: 0 })
        agg.get(k).count += 1
      }
      const edges = [...agg.values()].map((a) => aggregateEdge(a.gs, a.gt, a.label, a.predicate, a.count))

      return finalizeView(nodes, edges, { strategy: 'semantic', groupBy }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Strategy 2 — structural slicing (neighbourhood + budget + limits)
    // ---------------------------------------------------------------------
    function structuralSlice(kg, ontology, params, options) {
      const p = params ?? {}
      const focus = typeof p.focusId === 'string' && p.focusId !== '' ? p.focusId : null
      if (focus === null) return emptyView(kg, options, { strategy: 'structural' })

      const depth = clampInt(p.depth, 1, 10, 2)
      const nodeBudget = clampInt(p.nodeBudget, 1, 100000, 200)
      const predLimits = p.predicateLimits !== null && typeof p.predicateLimits === 'object' ? p.predicateLimits : {}

      // Predicate-aware adjacency (object edges only; rdf:type never traversed).
      const adj = new Map()
      function addAdj(a, predicate, b) {
        if (!adj.has(a)) adj.set(a, new Map())
        const byPred = adj.get(a)
        if (!byPred.has(predicate)) byPred.set(predicate, new Set())
        byPred.get(predicate).add(b)
      }
      for (const e of kg.edges ?? []) {
        if (SCHEMA_PREDICATES.has(e.predicate)) continue
        addAdj(e.source, e.predicate, e.target)
        addAdj(e.target, e.predicate, e.source)
      }

      const shown = new Set([focus])
      let budget = nodeBudget - 1
      let frontier = [focus]
      for (let d = 0; d < depth && budget > 0; d += 1) {
        const next = new Set()
        for (const current of frontier) {
          const byPred = adj.get(current)
          if (byPred === undefined) continue
          for (const [pred, nbs] of byPred) {
            const limit = Number.isFinite(predLimits[pred]) ? Math.max(0, predLimits[pred]) : Infinity
            const list = [...nbs]
            let i = 0
            for (; i < list.length && i < limit && budget > 0; i += 1) {
              const nb = list[i]
              if (!shown.has(nb)) { shown.add(nb); next.add(nb); budget -= 1 }
            }
          }
        }
        frontier = [...next]
      }

      // Hidden neighbours of every shown node (the frontier beyond depth/limits).
      const hiddenByOwner = new Map()
      function addHidden(owner, pred, member) {
        if (!hiddenByOwner.has(owner)) hiddenByOwner.set(owner, new Map())
        const byPred = hiddenByOwner.get(owner)
        if (!byPred.has(pred)) byPred.set(pred, new Set())
        byPred.get(pred).add(member)
      }
      for (const id of shown) {
        const byPred = adj.get(id)
        if (byPred === undefined) continue
        for (const [pred, nbs] of byPred) {
          for (const nb of nbs) if (!shown.has(nb)) addHidden(id, pred, nb)
        }
      }

      const nodes = new Map()
      for (const id of shown) nodes.set(id, entityNode(ontology, id, { isFocus: id === focus }))
      for (const id of shown) {
        const cls = ontology.classOf.get(id)
        if (cls !== undefined && !nodes.has(cls)) nodes.set(cls, classNode(ontology, cls, { context: true }))
      }

      const edges = []
      for (const raw of kg.edges ?? []) {
        if (SCHEMA_PREDICATES.has(raw.predicate)) continue
        if (shown.has(raw.source) && shown.has(raw.target)) edges.push(directEdge(raw))
      }
      for (const id of shown) {
        const cls = ontology.classOf.get(id)
        if (cls !== undefined && nodes.has(cls)) edges.push(typeEdge(id, cls))
      }
      for (const [owner, byPred] of hiddenByOwner) {
        for (const [pred, members] of byPred) {
          if (members.size === 0) continue
          const memberList = [...members]
          const cid = `hidden:${owner}\u0000${pred}`
          nodes.set(cid, clusterNode(cid, `${compactName(pred)} +${memberList.length}`, { members: memberList, groupBy: 'predicate' }))
          edges.push(edge(`hid:${cid}`, owner, cid, 'aggregate', { label: `${compactName(pred)} ×${memberList.length}`, predicate: pred, count: memberList.length }))
        }
      }

      return finalizeView(nodes, edges, { strategy: 'structural', focusId: focus }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Strategy 3 — hierarchical summarization (semantic/structural signatures)
    // ---------------------------------------------------------------------
    function signatureOf(kg, ontology, id, groupBy) {
      if (groupBy === 'structure') {
        const outPred = new Set()
        const inPred = new Set()
        for (const e of kg.edges ?? []) {
          if (SCHEMA_PREDICATES.has(e.predicate)) continue
          if (e.source === id) outPred.add(e.predicate)
          if (e.target === id) inPred.add(e.predicate)
        }
        const out = [...outPred].sort()
        const inn = [...inPred].sort()
        const key = `out:${out.join('|')}||in:${inn.join('|')}`
        const labelParts = [...new Set([...out, ...inn])].slice(0, 3).map(compactName)
        return { key, label: labelParts.length > 0 ? labelParts.join('+') : '(isolated)' }
      }

      if (groupBy === 'full') {
        const types = (ontology.typeOf.get(id) ? [...ontology.typeOf.get(id)].filter((t) => !isMetaType(t)).sort() : [])
        const outPred = new Set()
        const inPred = new Set()
        for (const e of kg.edges ?? []) {
          if (SCHEMA_PREDICATES.has(e.predicate)) continue
          if (e.source === id) outPred.add(e.predicate)
          if (e.target === id) inPred.add(e.predicate)
        }
        const typeKey = types.length > 0 ? types.join('|') : 'untyped'
        const structKey = `out:${[...outPred].sort().join('|')}||in:${[...inPred].sort().join('|')}`
        const key = `${typeKey}@@${structKey}`
        const typeLabel = types.length > 0 ? types.map((t) => compactName(t)).join('+') : 'untyped'
        const structLabel = [...new Set([...outPred, ...inPred])].slice(0, 2).map(compactName).join('+')
        return { key, label: structLabel !== '' ? `${typeLabel} · ${structLabel}` : typeLabel }
      }

      // default: 'type' — the semantic type signature.
      const types = (ontology.typeOf.get(id) ? [...ontology.typeOf.get(id)].filter((t) => !isMetaType(t)).sort() : [])
      return {
        key: types.length > 0 ? types.join('|') : 'untyped',
        label: types.length > 0 ? types.map((t) => compactName(t)).join('+') : '(untyped)',
      }
    }

    function summarizeSlice(kg, ontology, params, options) {
      const p = params ?? {}
      const groupBy = p.groupBy === 'structure' || p.groupBy === 'full' ? p.groupBy : 'type'
      const maxClusters = clampInt(p.maxClusters, 1, 500, 30)

      const entities = (kg.nodes ?? []).filter((n) => !ontology.classIds.has(n.id) && !ontology.propertyIds.has(n.id))
      const groups = new Map()
      for (const n of entities) {
        const sig = signatureOf(kg, ontology, n.id, groupBy)
        if (!groups.has(sig.key)) groups.set(sig.key, { label: sig.label, members: [] })
        groups.get(sig.key).members.push(n.id)
      }

      const sorted = [...groups.values()].sort((a, b) => b.members.length - a.members.length)
      const top = sorted.slice(0, maxClusters)

      const nodes = new Map()
      const clusterOf = new Map()
      top.forEach((g, i) => {
        const cid = `sum:${groupBy}:${i}`
        nodes.set(cid, clusterNode(cid, `${g.label} (${g.members.length})`, { members: g.members, groupBy }))
        for (const m of g.members) clusterOf.set(m, cid)
      })

      const agg = new Map()
      for (const e of kg.edges ?? []) {
        if (SCHEMA_PREDICATES.has(e.predicate)) continue
        const cs = clusterOf.get(e.source)
        const ct = clusterOf.get(e.target)
        if (cs === undefined || ct === undefined || cs === ct) continue
        const k = `${cs}\u0000${e.predicate}\u0000${ct}`
        if (!agg.has(k)) agg.set(k, { cs, ct, predicate: e.predicate, label: e.label, count: 0 })
        agg.get(k).count += 1
      }
      const edges = [...agg.values()].map((a) => aggregateEdge(a.cs, a.ct, a.label, a.predicate, a.count))

      return finalizeView(nodes, edges, { strategy: 'summarize', groupBy }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Strategy 4 — SPARQL slicing (SELECT subset: BGP + FILTER + LIMIT/OFFSET)
    // ---------------------------------------------------------------------
    function tokenizeSparql(text) {
      const tokens = []
      const s = String(text ?? '')
      let i = 0
      while (i < s.length) {
        const ch = s[i]
        if (/\s/.test(ch)) { i += 1; continue }
        if (ch === '#') { while (i < s.length && s[i] !== '\n') i += 1; continue }
        if (ch === '?') {
          let j = i + 1
          while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j += 1
          tokens.push({ kind: 'var', value: s.slice(i + 1, j) })
          i = j
          continue
        }
        if (ch === '<') {
          let j = i + 1
          while (j < s.length && s[j] !== '>') j += 1
          tokens.push({ kind: 'iri', value: s.slice(i + 1, j) })
          i = Math.min(s.length, j + 1)
          continue
        }
        if (ch === '"') {
          let j = i + 1
          let value = ''
          while (j < s.length && s[j] !== '"') {
            if (s[j] === '\\' && j + 1 < s.length) { value += s[j + 1]; j += 2; continue }
            value += s[j]
            j += 1
          }
          j = Math.min(s.length, j + 1)
          // optional @lang or ^^type suffix
          if (s[j] === '@') {
            j += 1
            while (j < s.length && /[A-Za-z0-9-]/.test(s[j])) j += 1
          } else if (s[j] === '^' && s[j + 1] === '^') {
            j += 2
            if (s[j] === '<') { while (j < s.length && s[j] !== '>') j += 1; j += 1 }
            else { while (j < s.length && /[A-Za-z0-9_:.-]/.test(s[j])) j += 1 }
          }
          tokens.push({ kind: 'literal', value })
          i = j
          continue
        }
        if (ch === '_' && s[i + 1] === ':') {
          let j = i + 2
          while (j < s.length && /[A-Za-z0-9_.-]/.test(s[j])) j += 1
          tokens.push({ kind: 'blank', value: s.slice(i + 2, j) })
          i = j
          continue
        }
        if ('{}().;,[]'.includes(ch)) { tokens.push({ kind: 'punct', value: ch }); i += 1; continue }
        // word / prefixed name
        if (/[A-Za-z_]/.test(ch)) {
          let j = i
          while (j < s.length && /[A-Za-z0-9_.:-]/.test(s[j])) j += 1
          tokens.push({ kind: 'name', value: s.slice(i, j) })
          i = j
          continue
        }
        // numeric literal (LIMIT/OFFSET counts)
        if (/[0-9]/.test(ch)) {
          let j = i
          while (j < s.length && /[0-9]/.test(s[j])) j += 1
          tokens.push({ kind: 'name', value: s.slice(i, j) })
          i = j
          continue
        }
        // other: skip
        i += 1
      }
      return tokens
    }

    function parseSparqlSelect(query) {
      const tokens = tokenizeSparql(query)
      const prefixes = {}
      let index = 0
      function peek() { return tokens[index] }
      function consume() { return tokens[index++] }

      // Collect PREFIX declarations anywhere before/around the query.
      for (let k = 0; k < tokens.length; k += 1) {
        if (tokens[k].kind === 'name' && tokens[k].value.toUpperCase() === 'PREFIX') {
          const pfxTok = tokens[k + 1]
          const iriTok = tokens[k + 2]
          if (pfxTok && pfxTok.kind === 'name' && iriTok && iriTok.kind === 'iri') prefixes[pfxTok.value.slice(0, -1)] = iriTok.value
        }
      }

      // Locate SELECT … WHERE.
      let selectIdx = -1
      for (let k = 0; k < tokens.length; k += 1) {
        if (tokens[k].kind === 'name' && tokens[k].value.toUpperCase() === 'SELECT') { selectIdx = k; break }
      }
      if (selectIdx < 0) throw new Error('not a SELECT query')

      const variables = []
      let whereIdx = -1
      for (let k = selectIdx + 1; k < tokens.length; k += 1) {
        const t = tokens[k]
        if (t.kind === 'name' && t.value.toUpperCase() === 'WHERE') { whereIdx = k; break }
        if (t.kind === 'punct' && t.value === '*') variables.push('*')
        else if (t.kind === 'var') variables.push(t.value)
      }
      if (whereIdx < 0) throw new Error('missing WHERE clause')

      // Extract the { … } WHERE block.
      let brace = -1
      for (let k = whereIdx + 1; k < tokens.length; k += 1) {
        if (tokens[k].kind === 'punct' && tokens[k].value === '{') { brace = k; break }
      }
      if (brace < 0) throw new Error('missing WHERE group')
      let depth = 0
      let end = -1
      for (let k = brace; k < tokens.length; k += 1) {
        if (tokens[k].kind === 'punct' && tokens[k].value === '{') depth += 1
        else if (tokens[k].kind === 'punct' && tokens[k].value === '}') { depth -= 1; if (depth === 0) { end = k; break } }
      }
      if (end < 0) throw new Error('unclosed WHERE group')
      const body = tokens.slice(brace + 1, end)

      // Split body into triple-pattern groups (on `.` at depth 0) and FILTER exprs.
      const patterns = []
      const filters = []
      let current = []
      let filterParens = 0
      for (const t of body) {
        if (t.kind === 'punct' && t.value === '(') filterParens += 1
        if (t.kind === 'punct' && t.value === ')') filterParens -= 1
        if (filterParens === 0 && t.kind === 'name' && t.value.toUpperCase() === 'FILTER') {
          if (current.length > 0) patterns.push(current)
          current = [t]
          continue
        }
        if (filterParens === 0 && t.kind === 'punct' && t.value === '.') {
          if (current.length > 0) patterns.push(current)
          current = []
          continue
        }
        current.push(t)
      }
      if (current.length > 0) patterns.push(current)

      const parsed = []
      for (const group of patterns) {
        if (group.length > 0 && group[0].kind === 'name' && group[0].value.toUpperCase() === 'FILTER') {
          filters.push(group)
          continue
        }
        parsed.push(...parseTripleGroup(group, prefixes))
      }

      let limit = null
      let offset = 0
      for (let k = end + 1; k < tokens.length; k += 1) {
        if (tokens[k].kind === 'name' && tokens[k].value.toUpperCase() === 'LIMIT') {
          const n = tokens[k + 1]
          if (n && n.kind === 'name' && /^\d+$/.test(n.value)) limit = Number.parseInt(n.value, 10)
        }
        if (tokens[k].kind === 'name' && tokens[k].value.toUpperCase() === 'OFFSET') {
          const n = tokens[k + 1]
          if (n && n.kind === 'name' && /^\d+$/.test(n.value)) offset = Number.parseInt(n.value, 10)
        }
      }

      return { variables, patterns: parsed, filters, limit, offset, prefixes }
    }

    function termFromToken(tok, prefixes) {
      if (tok.kind === 'var') return { kind: 'var', value: tok.value }
      if (tok.kind === 'iri') return { kind: 'iri', value: tok.value }
      if (tok.kind === 'blank') return { kind: 'blank', value: `_:${tok.value}` }
      if (tok.kind === 'literal') return { kind: 'literal', value: tok.value }
      if (tok.kind === 'name') {
        if (tok.value === 'a') return { kind: 'iri', value: RDF_TYPE }
        if (tok.value.includes(':')) {
          const idx = tok.value.indexOf(':')
          const prefix = tok.value.slice(0, idx)
          const local = tok.value.slice(idx + 1)
          const ns = prefixes[prefix]
          if (ns !== undefined) return { kind: 'iri', value: ns + local }
          const resolved = resolvePrefixed(tok.value)
          if (resolved !== null) return { kind: 'iri', value: resolved }
          return { kind: 'iri', value: tok.value } // unknown prefix → treat literally
        }
        // bare name: treat as relative IRI (best effort)
        return { kind: 'iri', value: tok.value }
      }
      return null
    }

    function parseTripleGroup(group, prefixes) {
      // A group is one TriplesSameSubject (possibly with `;`/`,` object lists),
      // possibly with a trailing FILTER (already split out).
      const terms = []
      for (const t of group) {
        if (t.kind === 'punct' && (t.value === ';' || t.value === ',')) continue
        if (t.kind === 'punct') continue
        terms.push(t)
      }
      const out = []
      if (terms.length < 3) return out
      const subject = termFromToken(terms[0], prefixes)
      let idx = 1
      while (idx + 1 < terms.length) {
        const predicate = termFromToken(terms[idx], prefixes)
        const object = termFromToken(terms[idx + 1], prefixes)
        if (subject === null || predicate === null || object === null) { idx += 2; continue }
        out.push([subject, predicate, object])
        idx += 2
      }
      return out
    }

    function matchPatterns(quads, patterns) {
      let bindings = [{}]
      for (const pat of patterns) {
        const next = []
        for (const b of bindings) {
          for (const q of quads) {
            const sVal = matchTerm(pat[0], q.s, b, false)
            if (sVal === null) continue
            const pVal = matchTerm(pat[1], q.p, b, false)
            if (pVal === null) continue
            const oVal = matchTerm(pat[2], q.o, b, q.literal === true)
            if (oVal === null) continue
            const merged = { ...b }
            assignVar(merged, pat[0], sVal)
            assignVar(merged, pat[1], pVal)
            assignVar(merged, pat[2], oVal)
            next.push(merged)
          }
        }
        bindings = next
      }
      return bindings
    }

    function matchTerm(term, value, binding, isLiteral) {
      if (term.kind === 'var') {
        if (binding[term.value] !== undefined) return binding[term.value] === value ? value : null
        return value
      }
      if (term.kind === 'literal') return isLiteral && term.value === value ? value : null
      if (term.kind === 'iri' || term.kind === 'blank') return term.value === value ? value : null
      return null
    }

    function assignVar(binding, term, value) {
      if (term.kind === 'var') binding[term.value] = value
    }

    function applyFilters(bindings, filters) {
      if (filters.length === 0) return bindings
      return bindings.filter((b) => filters.every((f) => evalFilter(f, b)))
    }

    function evalFilter(filterTokens, binding) {
      // Reconstruct a compact expression string from the tokens.
      const text = filterTokens.map((t) => {
        if (t.kind === 'var') return `?${t.value}`
        if (t.kind === 'literal') return JSON.stringify(t.value)
        if (t.kind === 'iri') return `<${t.value}>`
        if (t.kind === 'name') return t.value
        if (t.kind === 'punct') return t.value
        return ''
      }).join(' ')
      const m = /regex\s*\(\s*\?(\w+)\s*,\s*"([^"]*)"\s*\)/i.exec(text)
      if (m !== null) {
        const value = binding[m[1]]
        if (value === undefined) return true
        try { return new RegExp(m[2], 'i').test(String(value)) } catch { return true }
      }
      const eq = /(\?(\w+)|\?(\w+)?)\s*(!=|=)\s*"([^"]*)"|(\?(\w+))\s*(=)\s*(\?(\w+))/.exec(text)
      if (eq !== null) {
        // equality with a literal: `?x = "v"`
        const litEq = /(\?(\w+))\s*(!=|=)\s*"([^"]*)"/.exec(text)
        if (litEq !== null) {
          const value = binding[litEq[2]]
          if (value === undefined) return true
          const eqOp = litEq[3]
          return eqOp === '=' ? value === litEq[4] : value !== litEq[4]
        }
        const varEq = /(\?(\w+))\s*(=)\s*(\?(\w+))/.exec(text)
        if (varEq !== null) {
          const a = binding[varEq[2]]
          const b = binding[varEq[4]]
          return a === undefined || b === undefined ? true : a === b
        }
      }
      return true // unknown filter → keep (permissive)
    }

    function sparqlSlice(kg, ontology, params, options) {
      const p = params ?? {}
      const query = typeof p.query === 'string' ? p.query.trim() : ''
      if (query === '') return emptyView(kg, options, { strategy: 'sparql' })

      const parsed = parseSparqlSelect(query)
      let bindings = matchPatterns(kg.quads ?? [], parsed.patterns)
      bindings = applyFilters(bindings, parsed.filters)
      if (parsed.offset > 0) bindings = bindings.slice(parsed.offset)
      if (parsed.limit !== null) bindings = bindings.slice(0, parsed.limit)

      const vars = parsed.variables.includes('*') ? null : new Set(parsed.variables)

      const matched = new Set()
      for (const b of bindings) {
        for (const [v, value] of Object.entries(b)) {
          if (vars !== null && !vars.has(v)) continue
          if (typeof value !== 'string') continue
          if (ontology.nodeById.has(value)) matched.add(value)
        }
      }
      // Also include IRIs that appear as constants in the patterns (subject/object).
      for (const pat of parsed.patterns) {
        for (const term of [pat[0], pat[2]]) {
          if ((term.kind === 'iri' || term.kind === 'blank') && ontology.nodeById.has(term.value)) matched.add(term.value)
        }
      }

      const nodes = new Map()
      for (const id of matched) nodes.set(id, entityNode(ontology, id))
      for (const id of matched) {
        const cls = ontology.classOf.get(id)
        if (cls !== undefined && !nodes.has(cls)) nodes.set(cls, classNode(ontology, cls, { context: true }))
      }
      const edges = []
      for (const raw of kg.edges ?? []) {
        if (SCHEMA_PREDICATES.has(raw.predicate)) continue
        if (matched.has(raw.source) && matched.has(raw.target)) edges.push(directEdge(raw))
      }
      for (const id of matched) {
        const cls = ontology.classOf.get(id)
        if (cls !== undefined && nodes.has(cls)) edges.push(typeEdge(id, cls))
      }

      return finalizeView(nodes, edges, { strategy: 'sparql' }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Strategy 5 — SHACL slicing
    // ---------------------------------------------------------------------
    function listItems(kg, head) {
      // Walk an RDF list (rdf:first / rdf:rest) from `head`, returning item ids.
      const out = []
      const seen = new Set()
      let current = head
      const first = `${RDF}first`
      const rest = `${RDF}rest`
      const nil = `${RDF}nil`
      while (current !== null && current !== nil && !seen.has(current)) {
        seen.add(current)
        let item = null
        let next = null
        for (const q of kg.quads ?? []) {
          if (q.literal) continue
          if (q.s === current && q.p === first) item = q.o
          if (q.s === current && q.p === rest) next = q.o
        }
        if (item !== null) out.push(item)
        current = next
      }
      return out
    }

    function detectShapes(kg, ontology) {
      const shapes = new Map()
      const index = new Map()
      for (const q of kg.quads ?? []) {
        if (!index.has(q.s)) index.set(q.s, { types: new Set(), rels: new Map() })
        const rec = index.get(q.s)
        if (q.p === RDF_TYPE && !q.literal) rec.types.add(q.o)
        else {
          if (!rec.rels.has(q.p)) rec.rels.set(q.p, [])
          rec.rels.get(q.p).push(q)
        }
      }

      const valuesOf = (id, pred) => (index.get(id)?.rels.get(pred) ?? []).map((q) => q.o)

      for (const [id, rec] of index) {
        const isShape = rec.types.has(`${SH}NodeShape`) || rec.types.has(`${SH}PropertyShape`) || rec.types.has(`${SH}Shape`)
        if (!isShape) continue
        const shape = {
          id,
          kind: rec.types.has(`${SH}PropertyShape`) ? 'PropertyShape' : 'NodeShape',
          targets: new Set(),
          paths: [],
          name: null,
          targetClass: valuesOf(id, `${SH}targetClass`),
          targetNode: valuesOf(id, `${SH}targetNode`),
          targetSubjectsOf: valuesOf(id, `${SH}targetSubjectsOf`),
          targetObjectsOf: valuesOf(id, `${SH}targetObjectsOf`),
          rawPath: valuesOf(id, `${SH}path`),
        }
        shapes.set(id, shape)
      }

      for (const shape of shapes.values()) {
        // name from sh:name / rdfs:label (node props hold literal labels)
        const node = ontology.nodeById.get(shape.id)
        if (node !== undefined && Array.isArray(node.props)) {
          for (const prop of node.props) {
            if ((prop.label === 'sh:name' || prop.label === 'rdfs:label') && shape.name === null) shape.name = prop.value
          }
        }
        // direct IRI paths only (property paths as RDF lists are flattened via rdf:first)
        for (const raw of shape.rawPath) {
          if (typeof raw === 'string') {
            if (raw.startsWith('_:')) { shape.paths.push(...listItems(kg, raw)) }
            else if (raw.startsWith('http')) shape.paths.push(raw)
          }
        }
        for (const c of shape.targetClass) for (const inst of transitiveInstances(ontology, c)) shape.targets.add(inst)
        for (const n of shape.targetNode) if (typeof n === 'string' && n !== '') shape.targets.add(n)
        for (const p of shape.targetSubjectsOf) { for (const q of kg.quads ?? []) if (!q.literal && q.p === p) shape.targets.add(q.s) }
        for (const p of shape.targetObjectsOf) { for (const q of kg.quads ?? []) if (!q.literal && q.p === p) shape.targets.add(q.o) }
        shape.targets = [...shape.targets]
      }
      return shapes
    }

    function shaclSlice(kg, ontology, params, options) {
      const p = params ?? {}
      const shapeIds = new Set((p.shapeIds ?? []).filter((v) => typeof v === 'string' && v !== ''))
      const shapes = detectShapes(kg, ontology)
      const selected = shapeIds.size > 0 ? [...shapes.values()].filter((s) => shapeIds.has(s.id)) : [...shapes.values()]

      const nodes = new Map()
      const edges = []
      const seenEdges = new Set()
      for (const shape of selected) {
        const cid = `shape:${shape.id}`
        const label = shape.name !== null ? shape.name : nameOf(ontology, shape.id)
        nodes.set(cid, clusterNode(cid, `${label} (${shape.targets.length})`, {
          members: shape.targets,
          groupBy: 'shacl',
        }))
        for (const t of shape.targets.slice(0, 200)) {
          if (!nodes.has(t)) nodes.set(t, entityNode(ontology, t))
          edges.push(shapeEdge(cid, t, 'target', `${SH}target`))
        }
        for (const path of shape.paths.slice(0, 8)) {
          for (const raw of kg.edges ?? []) {
            if (raw.predicate !== path) continue
            if (!shape.targets.includes(raw.source) && !shape.targets.includes(raw.target)) continue
            const eid = `shapev:${raw.id}`
            if (seenEdges.has(eid)) continue
            seenEdges.add(eid)
            edges.push(shapeEdge(raw.source, raw.target, raw.label, raw.predicate))
          }
        }
      }

      return finalizeView(nodes, edges, { strategy: 'shacl' }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Strategy 6 — OWL-aware slicing (axioms + restrictions as units)
    // ---------------------------------------------------------------------
    function owlSlice(kg, ontology, params, options) {
      const axiomGroups = new Map()
      function addGroup(key, label, predicate, member) {
        if (!axiomGroups.has(key)) axiomGroups.set(key, { key, label, predicate, members: new Set() })
        axiomGroups.get(key).members.add(member)
      }

      // Class-level axioms: one unit per predicate.
      for (const q of kg.quads ?? []) {
        if (q.literal) continue
        if (OWL_CLASS_AXIOMS.has(q.p)) {
          const key = `class:${q.p}`
          addGroup(key, compactName(q.p), q.p, q.s)
          addGroup(key, compactName(q.p), q.p, q.o)
        }
        if (OWL_PROPERTY_AXIOMS.has(q.p)) {
          const key = `property:${q.p}`
          addGroup(key, compactName(q.p), q.p, q.s)
          addGroup(key, compactName(q.p), q.p, q.o)
        }
        if (q.p === `${OWL}propertyChainAxiom`) {
          const chain = listItems(kg, q.o)
          const key = `propertyChain:${q.s}`
          addGroup(key, 'owl:propertyChainAxiom', q.p, q.s)
          for (const item of chain) addGroup(key, 'owl:propertyChainAxiom', q.p, item)
        }
      }

      // Restrictions: `?r owl:onProperty ?p ; owl:<kind> ?v` → one unit per (kind, p).
      const restrictions = new Map()
      for (const q of kg.quads ?? []) {
        if (q.literal) continue
        if (q.p === `${OWL}onProperty`) restrictions.set(q.s, { property: q.o, kinds: new Map() })
      }
      for (const [rid, rec] of restrictions) {
        for (const q of kg.quads ?? []) {
          if (q.literal || q.s !== rid) continue
          if (OWL_RESTRICTION_KINDS.has(q.p)) {
            const key = `restriction:${q.p}\u0000${rec.property}`
            if (!rec.kinds.has(q.p)) rec.kinds.set(q.p, new Set())
            rec.kinds.get(q.p).add(q.o)
          }
        }
      }
      for (const [rid, rec] of restrictions) {
        for (const [kind, values] of rec.kinds) {
          const key = `restriction:${kind}\u0000${rec.property}`
          addGroup(key, compactName(kind), kind, rec.property)
          for (const v of values) addGroup(key, compactName(kind), kind, v)
        }
      }

      const nodes = new Map()
      const edges = []
      for (const ax of axiomGroups.values()) {
        const cid = `axiom:${ax.key}`
        const members = [...ax.members]
        nodes.set(cid, clusterNode(cid, `${ax.label} (${members.length})`, { members, groupBy: 'owl' }))
        for (const m of members.slice(0, 200)) {
          if (!nodes.has(m)) nodes.set(m, entityNode(ontology, m))
          edges.push(axiomEdge(cid, m, ax.label, ax.predicate))
        }
      }
      return finalizeView(nodes, edges, { strategy: 'owl' }, kg, options)
    }

    // ---------------------------------------------------------------------
    // Dispatch + interactive expansion
    // ---------------------------------------------------------------------
    const SLICE_STRATEGY_REGISTRY = {
      semantic: semanticSlice,
      structural: structuralSlice,
      summarize: summarizeSlice,
      sparql: sparqlSlice,
      shacl: shaclSlice,
      owl: owlSlice,
    }

    function slice(kg, ontology, request, options) {
      const strategy = request?.strategy
      const impl = SLICE_STRATEGY_REGISTRY[strategy]
      if (typeof impl !== 'function') throw new Error(`dsh-kgv: unknown slice strategy '${String(strategy)}'`)
      return impl(kg, ontology, request?.params ?? {}, options)
    }

    /**
     * Expand an aggregated `cluster` node in place: replace it with its member
     * entities (plus their object edges to the rest of the view and their class
     * context), leaving every other node/edge untouched so the caller can re-seed
     * those node positions and preserve the existing layout.
     */
    function expandSlice(kg, ontology, view, node, options) {
      if (node === null || node === undefined || node.kind !== 'cluster') return view
      const members = Array.isArray(node.members) ? node.members : []
      if (members.length === 0) return view

      const memberSet = new Set(members)
      const nodes = new Map()
      for (const n of (view?.nodes ?? [])) if (n.id !== node.id) nodes.set(n.id, n)
      for (const m of members) {
        if (!nodes.has(m)) nodes.set(m, entityNode(ontology, m))
      }
      for (const m of members) {
        const cls = ontology.classOf.get(m)
        if (cls !== undefined && !nodes.has(cls)) nodes.set(cls, classNode(ontology, cls, { context: true }))
      }

      const keptIds = new Set(nodes.keys())
      const edges = []
      const seen = new Set()
      function pushEdge(e) {
        if (seen.has(e.id)) return
        seen.add(e.id)
        edges.push(e)
      }
      for (const e of (view?.edges ?? [])) {
        if (e.source === node.id || e.target === node.id) continue
        if (keptIds.has(e.source) && keptIds.has(e.target)) pushEdge(e)
      }
      for (const raw of kg.edges ?? []) {
        if (SCHEMA_PREDICATES.has(raw.predicate)) continue
        const involved = memberSet.has(raw.source) || memberSet.has(raw.target)
        if (!involved) continue
        if (keptIds.has(raw.source) && keptIds.has(raw.target)) pushEdge(directEdge(raw))
      }
      for (const m of members) {
        const cls = ontology.classOf.get(m)
        if (cls !== undefined && nodes.has(cls)) pushEdge(typeEdge(m, cls))
      }

      const extraMeta = { ...(view?.meta ?? {}), expanded: node.id }
      return finalizeView(nodes, edges, extraMeta, kg, options)
    }

    const STRATEGY_LABELS = {
      semantic: 'Semantic',
      structural: 'Structural',
      summarize: 'Summarize',
      sparql: 'SPARQL',
      shacl: 'SHACL',
      owl: 'OWL',
    }

    return {
      RDF_TYPE,
      SH,
      SLICE_STRATEGY_REGISTRY,
      STRATEGY_LABELS,
      DEFAULT_MAX_NODES,
      MAX_CLUSTER_MEMBERS,
      slice,
      semanticSlice,
      structuralSlice,
      summarizeSlice,
      sparqlSlice,
      shaclSlice,
      owlSlice,
      expandSlice,
      parseSparqlSelect,
      matchPatterns,
      detectShapes,
      listItems,
      namespaceOf,
      compactName,
      resolvePrefixed,
      labelOf,
      nameOf,
    }
  },
})
