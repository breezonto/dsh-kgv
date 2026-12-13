/**
 * dsh-kgv — `client.rdf.js` (package-local chunk).
 *
 * RDF data access and processing. This chunk is pure: it never performs a
 * dynamic `import()` itself, so the exact same source runs in the browser
 * module system and inside the Node test harness. The N3 module loader is
 * injected by the caller (`client.js` supplies the browser `import()`; the
 * test harness supplies a locally installed `n3`).
 *
 * Layer 1 of the ontology-driven pipeline: raw triples → `KnowledgeGraph`.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  chunk: 'client.rdf.js',
  factory(require) {
    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------
    const N3_URL = 'https://cdn.jsdelivr.net/npm/n3@2.13.12/+esm'
    // Streaming RDF/XML parser for `.owl` / `.rdf` documents (OWL ontologies
    // serialized as RDF/XML, which N3.js cannot parse).
    const RDFXML_URL = 'https://cdn.jsdelivr.net/npm/rdfxml-streaming-parser@2.4.0/+esm'
    // Tim Berners-Lee's FOAF card — a small, real, CORS-enabled RDF document.
    const DEFAULT_RDF_URL = 'https://raw.githubusercontent.com/RDFLib/rdflib/main/test/data/timbl-card.n3'

    // A small deterministic TBox+ABox example used by the "Load example
    // ontology" action and by the integration tests. It exercises class
    // hierarchy (subClassOf), object properties, domain/range, and instances.
    const EXAMPLE_ONTOLOGY_BASE = 'http://example.org/uni#'
    const EXAMPLE_ONTOLOGY_TTL = [
      '@prefix : <http://example.org/uni#> .',
      '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
      '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
      '@prefix owl: <http://www.w3.org/2002/07/owl#> .',
      '',
      ':Person a owl:Class .',
      ':Student a owl:Class ; rdfs:subClassOf :Person .',
      ':Professor a owl:Class ; rdfs:subClassOf :Person .',
      ':Course a owl:Class .',
      '',
      ':teaches a owl:ObjectProperty ; rdfs:domain :Professor ; rdfs:range :Course .',
      ':enrolledIn a owl:ObjectProperty ; rdfs:domain :Student ; rdfs:range :Course .',
      ':knows a owl:ObjectProperty ; rdfs:domain :Person ; rdfs:range :Person .',
      '',
      ':alice a :Student ; rdfs:label "Alice" ; :knows :bob .',
      ':bob a :Student ; rdfs:label "Bob" ; :enrolledIn :cs101 .',
      ':carol a :Professor ; rdfs:label "Carol" ; :teaches :cs101 .',
      ':cs101 a :Course ; rdfs:label "Knowledge Engineering" .',
    ].join('\n')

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
      ['sh', 'http://www.w3.org/ns/shacl#'],
      ['sioc', 'http://rdfs.org/sioc/ns#'],
      ['solid', 'http://www.w3.org/ns/solid/terms#'],
      ['space', 'http://www.w3.org/ns/pim/space#'],
      ['ldp', 'http://www.w3.org/ns/ldp#'],
      ['cert', 'http://www.w3.org/ns/auth/cert#'],
      ['rsa', 'http://www.w3.org/ns/auth/rsa#'],
      ['cc', 'http://creativecommons.org/ns#'],
      ['w3c', 'http://www.w3.org/data#'],
      ['card', 'https://www.w3.org/People/Berners-Lee/card#'],
      ['wd', 'http://www.wikidata.org/entity/'],
      ['wdt', 'http://www.wikidata.org/prop/direct/'],
      ['uni', EXAMPLE_ONTOLOGY_BASE],
    ]
    const PREFIX_ENTRIES = PREFIXES
      .map(([prefix, ns]) => ({ prefix, ns }))
      .sort((a, b) => b.ns.length - a.ns.length)

    // Stable IRIs used outside the raw triples layer (identity links etc.).
    const OWL_SAMEAS = 'http://www.w3.org/2002/07/owl#sameAs'

    // ---------------------------------------------------------------------
    // Small helpers
    // ---------------------------------------------------------------------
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

    /**
     * Decompose an IRI into its `prefix` (from the known namespace table, or
     * null when unknown), `namespace` (the part up to and including the last
     * `#` or `/`), and `local` name. Used to surface domain/namespace info for
     * a node without a full namespace registry.
     */
    function iriParts(iri) {
      const value = typeof iri === 'string' ? iri : ''
      if (value === '') return { iri: value, prefix: null, namespace: '', local: value }
      for (const entry of PREFIX_ENTRIES) {
        if (value.startsWith(entry.ns)) {
          return { iri: value, prefix: entry.prefix, namespace: entry.ns, local: value.slice(entry.ns.length) }
        }
      }
      const hash = value.lastIndexOf('#')
      const slash = value.lastIndexOf('/')
      const cut = Math.max(hash, slash)
      if (cut >= 0) {
        return { iri: value, prefix: null, namespace: value.slice(0, cut + 1), local: value.slice(cut + 1) }
      }
      return { iri: value, prefix: null, namespace: '', local: value }
    }

    function detectFormat(text, requested) {
      if (requested === 'application/rdf+xml') return 'application/rdf+xml'
      if (requested === 'application/n-triples') return 'application/n-triples'
      if (requested === 'text/n3') return 'text/n3'
      const sample = String(text ?? '')
      // RDF/XML (`.owl` / `.rdf`): an XML declaration, an RDF root element, an
      // RDF namespace declaration, or an OWL ontology element.
      if (/<\?xml\b/i.test(sample) || /<rdf:RDF\b/i.test(sample) || /xmlns:rdf=/i.test(sample) || /<owl:Ontology\b/i.test(sample)) return 'application/rdf+xml'
      // Auto-detect: N-Triples starts with `<subject> <predicate> <object>`.
      for (const raw of sample.split('\n')) {
        const line = raw.trim()
        if (line === '' || line.startsWith('#')) continue
        return /^<\S+>\s+<\S+>\s+[<"_:]/.test(line) ? 'application/n-triples' : 'text/n3'
      }
      return 'text/n3'
    }

    // ---------------------------------------------------------------------
    // Knowledge Graph data model (engine- and parser-agnostic)
    // ---------------------------------------------------------------------
    // node: { id, label, kind: 'resource' | 'blank', value, props: [{label,value}] }
    // edge: { id, source, target, label, predicate }
    //   `label` is the human-readable predicate; `predicate` is the raw IRI
    //   (or blank id) so the ontology layer can compare it losslessly.
    // The model carries no layout coordinates: layout is an engine concern.

    function termId(term) {
      if (term.termType === 'BlankNode') return `_:${term.value}`
      if (term.termType === 'NamedNode') return term.value
      if (term.termType === 'Literal') return `literal:${term.value}`
      return String(term.value ?? 'term')
    }

    /**
     * The namespace part of an IRI: everything up to and including the last
     * `#` or `/`. Returns '' for values without a separator (or non-IRIs).
     * This is the grouping key for namespace slicing.
     */
    function namespaceOf(iri) {
      if (typeof iri !== 'string' || iri === '') return ''
      const hash = iri.lastIndexOf('#')
      const slash = iri.lastIndexOf('/')
      const cut = Math.max(hash, slash)
      return cut < 0 ? '' : iri.slice(0, cut + 1)
    }

    /**
     * Build a KnowledgeGraph from an array of RDF/JS quads (plain term objects).
     *
     * The model keeps the familiar `nodes`/`edges` shape for the LOD layers and
     * additionally records:
     *   - `quads` — a compact `{ s, p, o, g, literal }` triple store (string
     *     ids; `g` is null for the default graph) used by SPARQL/SHACL slicing;
     *   - `namedGraphs` — the Set of named-graph IRIs present in the source;
     *   - `namespaces` — the Set of namespace prefixes seen across all IRIs;
     *   - `graph` — the named graph (or null) on every object-property edge.
     */
    function buildKnowledgeGraph(quads) {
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
        const predId = predicate && predicate.termType === 'NamedNode'
          ? predicate.value
          : termId(predicate)
        relationCounts.set(predLabel, (relationCounts.get(predLabel) || 0) + 1)

        // Compact triple-store entry for query/SHACL slicing.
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
      return { nodes, edges, stats, entities: entities.slice(0, 200), relations, quads: compactQuads, namedGraphs, namespaces }
    }

    // ---------------------------------------------------------------------
    // RDF parsing seam
    // ---------------------------------------------------------------------
    // RdfParser = { parse(text, { format, baseIRI }) -> Promise<KnowledgeGraph> }
    // The N3 module loader is injected so the chunk stays testable and the
    // browser's dynamic `import()` lives only in the entry.

    /** N3.js adapter. `options.load` → () => Promise<n3 module namespace>. */
    function createN3RdfParser(options = {}) {
      const load = options.load
      let mod = null
      let loading = null
      function ensureLoaded() {
        if (typeof load !== 'function') {
          return Promise.reject(new Error('dsh-kgv: n3 parser has no module loader'))
        }
        if (loading === null) {
          loading = Promise.resolve()
            .then(load)
            .then((m) => { mod = m; return m })
            .catch((error) => { loading = null; throw error })
        }
        return loading
      }
      return {
        async parse(text, parseOptions = {}) {
          const n3 = await ensureLoaded()
          const format = detectFormat(text, parseOptions.format)
          const parser = new n3.Parser({ format, baseIRI: parseOptions.baseIRI })
          const quads = await Promise.resolve(parser.parse(text))
          return buildKnowledgeGraph(quads)
        },
      }
    }

    /** Build the parser registry from injected N3 + RDF/XML loaders. */
    function createRdfXmlParser(options = {}) {
      const load = options.load
      let mod = null
      let loading = null
      function ensureLoaded() {
        if (typeof load !== 'function') {
          return Promise.reject(new Error('dsh-kgv: rdfxml parser has no module loader'))
        }
        if (loading === null) {
          loading = Promise.resolve()
            .then(load)
            .then((m) => { mod = m; return m })
            .catch((error) => { loading = null; throw error })
        }
        return loading
      }
      return {
        async parse(text, parseOptions = {}) {
          const m = await ensureLoaded()
          const RdfXmlParser = (m && (m.RdfXmlParser || (m.default && m.default.RdfXmlParser))) || null
          if (typeof RdfXmlParser !== 'function') throw new Error('dsh-kgv: RDF/XML parser is unavailable')
          const quads = []
          await new Promise((resolve, reject) => {
            let parser
            try {
              parser = new RdfXmlParser({ baseIRI: parseOptions.baseIRI, trackPosition: true })
            } catch (error) { reject(error); return }
            parser.on('data', (quad) => quads.push(quad))
            parser.on('end', () => resolve())
            parser.on('error', (error) => reject(error))
            parser.write(text)
            parser.end()
          })
          return buildKnowledgeGraph(quads)
        },
      }
    }

    /** Build a format-dispatching parser registry from injected loaders. */
    function createRdfParsers(loadN3, loadRdfXml) {
      const n3 = createN3RdfParser({ load: loadN3 })
      const rdfxml = createRdfXmlParser({ load: loadRdfXml })
      const dispatch = {
        n3,
        rdfxml,
        // Route RDF/XML to the streaming parser, everything else to N3.js.
        async parse(text, parseOptions = {}) {
          const format = detectFormat(text, parseOptions.format)
          if (format === 'application/rdf+xml') return rdfxml.parse(text, parseOptions)
          return n3.parse(text, parseOptions)
        },
      }
      return dispatch
    }

    /** Fetch an RDF document and parse it through the supplied parser. */
    async function fetchRdf(url, format = 'auto', options = {}) {
      const parser = options.parser
      if (parser === undefined) throw new Error('dsh-kgv: fetchRdf requires an RdfParser')
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`)
      const text = await response.text()
      return parser.parse(text, { format, baseIRI: url })
    }

    /** Parse an in-memory RDF string (no network). */
    async function parseRdfText(text, format = 'auto', options = {}) {
      const parser = options.parser
      if (parser === undefined) throw new Error('dsh-kgv: parseRdfText requires an RdfParser')
      return parser.parse(text, { format, baseIRI: options.baseIRI })
    }

    return {
      N3_URL,
      RDFXML_URL,
      DEFAULT_RDF_URL,
      EXAMPLE_ONTOLOGY_BASE,
      EXAMPLE_ONTOLOGY_TTL,
      PREFIXES,
      PREFIX_ENTRIES,
      OWL_SAMEAS,
      truncate,
      prettify,
      iriParts,
      namespaceOf,
      detectFormat,
      termId,
      buildKnowledgeGraph,
      createN3RdfParser,
      createRdfXmlParser,
      createRdfParsers,
      fetchRdf,
      parseRdfText,
    }
  },
})
