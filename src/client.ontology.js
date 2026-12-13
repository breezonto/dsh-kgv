/**
 * dsh-kgv — `client.ontology.js` (package-local chunk).
 *
 * Semantic abstraction: turn the raw `KnowledgeGraph` (triples) into an
 * ontology view. This chunk is pure (no DOM, no dynamic `import()`), so it is
 * unit-tested directly and reused by the LOD layer without recomputation.
 *
 * Layer 2 of the ontology-driven pipeline:
 *   KnowledgeGraph → Ontology { classes, properties, hierarchy, membership }.
 *
 * Aggregated nodes/edges produced downstream are visual abstractions: this
 * layer never mutates the underlying `KnowledgeGraph`.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  chunk: 'client.ontology.js',
  factory(require) {
    // ---------------------------------------------------------------------
    // Vocabulary (stable IRIs used for classification)
    // ---------------------------------------------------------------------
    const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
    const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
    const OWL = 'http://www.w3.org/2002/07/owl#'
    const VOCABULARY = {
      RDF_TYPE: `${RDF}type`,
      RDF_PROPERTY: `${RDF}Property`,
      RDFS_CLASS: `${RDFS}Class`,
      RDFS_SUBCLASS_OF: `${RDFS}subClassOf`,
      RDFS_SUBPROPERTY_OF: `${RDFS}subPropertyOf`,
      RDFS_DOMAIN: `${RDFS}domain`,
      RDFS_RANGE: `${RDFS}range`,
      RDFS_LABEL: `${RDFS}label`,
      OWL_CLASS: `${OWL}Class`,
      OWL_OBJECT_PROPERTY: `${OWL}ObjectProperty`,
      OWL_DATATYPE_PROPERTY: `${OWL}DatatypeProperty`,
      OWL_ANNOTATION_PROPERTY: `${OWL}AnnotationProperty`,
    }

    const CLASS_DECLARATIONS = new Set([VOCABULARY.RDFS_CLASS, VOCABULARY.OWL_CLASS])
    const PROPERTY_DECLARATIONS = new Set([
      VOCABULARY.RDF_PROPERTY,
      VOCABULARY.OWL_OBJECT_PROPERTY,
      VOCABULARY.OWL_DATATYPE_PROPERTY,
      VOCABULARY.OWL_ANNOTATION_PROPERTY,
    ])
    // Predicates (in prettified form) used for human-readable labels in the
    // editor / detail contexts (class tree, breadcrumbs, cards). Graph node
    // labels use `nameOf` (compact IRI) instead — see client.semantic.js.
    const LABEL_PREDICATES = new Set(['rdfs:label', 'skos:prefLabel'])

    function addToSet(map, key, value) {
      if (map.has(key)) map.get(key).add(value)
      else map.set(key, new Set([value]))
    }

    function reverseMap(map) {
      const out = new Map()
      for (const [key, values] of map) {
        for (const value of values) addToSet(out, value, key)
      }
      return out
    }

    // ---------------------------------------------------------------------
    // Extraction
    // ---------------------------------------------------------------------
    /**
     * Build the ontology view of a `KnowledgeGraph`.
     * @param {object} kg - `{ nodes, edges, ... }` from `buildKnowledgeGraph`.
     * @returns the `Ontology` (plain object; no mutation of `kg`).
     */
    function buildOntology(kg) {
      const nodes = kg.nodes ?? []
      const edges = kg.edges ?? []
      const nodeById = new Map(nodes.map((n) => [n.id, n]))

      const typeOf = new Map()         // instance/class id -> Set<typeId>
      const labels = new Map()         // id -> human label (rdfs:label)
      const subclassOf = new Map()     // classId -> Set<superclassId>
      const subpropertyOf = new Map()  // propId -> Set<superPropId>
      const domainOf = new Map()       // propId -> classId
      const rangeOf = new Map()        // propId -> classId

      for (const edge of edges) {
        const p = edge.predicate
        if (p === VOCABULARY.RDF_TYPE) addToSet(typeOf, edge.source, edge.target)
        else if (p === VOCABULARY.RDFS_SUBCLASS_OF) addToSet(subclassOf, edge.source, edge.target)
        else if (p === VOCABULARY.RDFS_SUBPROPERTY_OF) addToSet(subpropertyOf, edge.source, edge.target)
        else if (p === VOCABULARY.RDFS_DOMAIN) domainOf.set(edge.source, edge.target)
        else if (p === VOCABULARY.RDFS_RANGE) rangeOf.set(edge.source, edge.target)
      }

      // Literal labels live on the subject node's `props` (literals never
      // become edges in the raw model).
      for (const node of nodes) {
        if (!Array.isArray(node.props)) continue
        for (const prop of node.props) {
          if (LABEL_PREDICATES.has(prop.label) && !labels.has(node.id)) labels.set(node.id, prop.value)
        }
      }

      // --- class detection ------------------------------------------------
      const classIds = new Set()
      const addClass = (id) => { if (typeof id === 'string' && id !== '') classIds.add(id) }
      for (const [id, types] of typeOf) {
        for (const t of types) if (CLASS_DECLARATIONS.has(t)) addClass(id)
      }
      // Objects of rdf:type are class candidates, but a meta term (rdfs:Class,
      // owl:Class, rdf:Property, owl:ObjectProperty, …) is vocabulary, not a
      // domain class.
      for (const types of typeOf.values()) {
        for (const t of types) {
          if (!CLASS_DECLARATIONS.has(t) && !PROPERTY_DECLARATIONS.has(t)) addClass(t)
        }
      }
      for (const [sub, supers] of subclassOf) { addClass(sub); for (const s of supers) addClass(s) }
      for (const c of domainOf.values()) addClass(c)
      for (const c of rangeOf.values()) addClass(c)

      // --- property detection ---------------------------------------------
      const propertyIds = new Set()
      const addProperty = (id) => { if (typeof id === 'string' && id !== '') propertyIds.add(id) }
      for (const [id, types] of typeOf) {
        for (const t of types) if (PROPERTY_DECLARATIONS.has(t)) addProperty(id)
      }
      for (const sub of subpropertyOf.keys()) addProperty(sub)
      for (const supers of subpropertyOf.values()) for (const s of supers) addProperty(s)
      for (const prop of domainOf.keys()) addProperty(prop)
      for (const prop of rangeOf.keys()) addProperty(prop)

      // --- instance membership --------------------------------------------
      const classOf = new Map()      // instance id -> primary class id
      const instancesOf = new Map()  // class id -> Set<instance id>
      for (const [id, types] of typeOf) {
        if (classIds.has(id)) continue // a class is not an instance of itself
        if (propertyIds.has(id)) continue // a property is not an instance
        let primary = null
        for (const t of types) if (!CLASS_DECLARATIONS.has(t) && !PROPERTY_DECLARATIONS.has(t)) { primary = t; break }
        if (primary === null) continue
        if (!classOf.has(id)) classOf.set(id, primary)
        for (const t of types) {
          if (CLASS_DECLARATIONS.has(t) || PROPERTY_DECLARATIONS.has(t)) continue
          addToSet(instancesOf, t, id)
        }
      }

      const classCount = classIds.size
      const propertyCount = propertyIds.size
      const instanceCount = classOf.size
      const untypedCount = nodes.filter((n) =>
        n.kind === 'resource' && !classIds.has(n.id) && !propertyIds.has(n.id) && !classOf.has(n.id)).length

      return {
        classIds,
        propertyIds,
        classOf,
        instancesOf,
        typeOf,
        subclassOf,
        superclassOf: reverseMap(subclassOf),
        subpropertyOf,
        domainOf,
        rangeOf,
        labels,
        nodeById,
        stats: { classCount, propertyCount, instanceCount, untypedCount },
      }
    }

    // ---------------------------------------------------------------------
    // Queries
    // ---------------------------------------------------------------------
    function isClass(ontology, id) { return ontology.classIds.has(id) }
    function isProperty(ontology, id) { return ontology.propertyIds.has(id) }
    function hasAnyClass(ontology) { return ontology.stats.classCount > 0 }

    /** Human label for any node id, preferring an rdfs:label then the raw label. */
    function labelOf(ontology, id) {
      if (ontology.labels.has(id)) return ontology.labels.get(id)
      const node = ontology.nodeById.get(id)
      if (node !== undefined && typeof node.label === 'string' && node.label !== '') return node.label
      return typeof id === 'string' ? id : String(id ?? '')
    }

    /** Transitive ancestors of a class (id inclusive) as a Set. */
    function ancestors(ontology, id) {
      const seen = new Set()
      const stack = [id]
      while (stack.length > 0) {
        const current = stack.pop()
        if (seen.has(current)) continue
        seen.add(current)
        const supers = ontology.subclassOf.get(current)
        if (supers !== undefined) for (const s of supers) stack.push(s)
      }
      return seen
    }

    /** Transitive descendants of a class (id inclusive) as a Set. */
    function descendants(ontology, id) {
      const seen = new Set()
      const stack = [id]
      while (stack.length > 0) {
        const current = stack.pop()
        if (seen.has(current)) continue
        seen.add(current)
        const subs = ontology.superclassOf.get(current)
        if (subs !== undefined) for (const s of subs) stack.push(s)
      }
      return seen
    }

    /** All instance ids that belong to a class or any of its subclasses. */
    function allInstancesOf(ontology, id) {
      const classes = descendants(ontology, id)
      const out = new Set()
      for (const c of classes) {
        const members = ontology.instancesOf.get(c)
        if (members !== undefined) for (const m of members) out.add(m)
      }
      return out
    }

    /** Class hierarchy as `{ roots, children }` for a collapsible tree. */
    function classHierarchy(ontology) {
      const children = new Map()
      for (const classId of ontology.classIds) {
        const direct = [...(ontology.superclassOf.get(classId) ?? [])]
        if (direct.length > 0) children.set(classId, direct.sort())
      }
      const roots = [...ontology.classIds]
        .filter((classId) => !(ontology.subclassOf.get(classId)?.size > 0))
        .sort()
      return { roots, children }
    }

    return {
      VOCABULARY,
      buildOntology,
      isClass,
      isProperty,
      hasAnyClass,
      labelOf,
      ancestors,
      descendants,
      allInstancesOf,
      classHierarchy,
    }
  },
})
