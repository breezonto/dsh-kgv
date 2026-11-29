/**
 * dsh-kgv test fixtures — RDF/JS-style term + quad builders and a small
 * university ontology (TBox + ABox) used across the unit and integration tests.
 */

export const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  owl: 'http://www.w3.org/2002/07/owl#',
  ex: 'http://example.org/uni#',
}

export const named = (value) => ({ termType: 'NamedNode', value })
export const blank = (value) => ({ termType: 'BlankNode', value })
export const literal = (value) => ({ termType: 'Literal', value })
export const quad = (subject, predicate, object) => ({ subject, predicate, object })

/**
 * The same TBox+ABox graph as `EXAMPLE_ONTOLOGY_TTL` in `client.rdf.js`, but
 * expressed as quads so the ontology/LOD layers can be tested without n3.
 *
 * Classes: Person ⊐ Student, Person ⊐ Professor, Course.
 * Properties: teaches (Professor→Course), enrolledIn (Student→Course),
 *             knows (Person→Person).
 * Instances: alice, bob (Student); carol (Professor); cs101 (Course).
 */
export function universityQuads() {
  const { rdf, rdfs, owl, ex } = NS
  return [
    quad(named(`${ex}Person`), named(`${rdf}type`), named(`${owl}Class`)),
    quad(named(`${ex}Student`), named(`${rdf}type`), named(`${owl}Class`)),
    quad(named(`${ex}Student`), named(`${rdfs}subClassOf`), named(`${ex}Person`)),
    quad(named(`${ex}Professor`), named(`${rdf}type`), named(`${owl}Class`)),
    quad(named(`${ex}Professor`), named(`${rdfs}subClassOf`), named(`${ex}Person`)),
    quad(named(`${ex}Course`), named(`${rdf}type`), named(`${owl}Class`)),

    quad(named(`${ex}teaches`), named(`${rdf}type`), named(`${owl}ObjectProperty`)),
    quad(named(`${ex}teaches`), named(`${rdfs}domain`), named(`${ex}Professor`)),
    quad(named(`${ex}teaches`), named(`${rdfs}range`), named(`${ex}Course`)),
    quad(named(`${ex}enrolledIn`), named(`${rdf}type`), named(`${owl}ObjectProperty`)),
    quad(named(`${ex}enrolledIn`), named(`${rdfs}domain`), named(`${ex}Student`)),
    quad(named(`${ex}enrolledIn`), named(`${rdfs}range`), named(`${ex}Course`)),
    quad(named(`${ex}knows`), named(`${rdf}type`), named(`${owl}ObjectProperty`)),
    quad(named(`${ex}knows`), named(`${rdfs}domain`), named(`${ex}Person`)),
    quad(named(`${ex}knows`), named(`${rdfs}range`), named(`${ex}Person`)),

    quad(named(`${ex}alice`), named(`${rdf}type`), named(`${ex}Student`)),
    quad(named(`${ex}alice`), named(`${rdfs}label`), literal('Alice')),
    quad(named(`${ex}alice`), named(`${ex}knows`), named(`${ex}bob`)),
    quad(named(`${ex}bob`), named(`${rdf}type`), named(`${ex}Student`)),
    quad(named(`${ex}bob`), named(`${rdfs}label`), literal('Bob')),
    quad(named(`${ex}bob`), named(`${ex}enrolledIn`), named(`${ex}cs101`)),
    quad(named(`${ex}carol`), named(`${rdf}type`), named(`${ex}Professor`)),
    quad(named(`${ex}carol`), named(`${rdfs}label`), literal('Carol')),
    quad(named(`${ex}carol`), named(`${ex}teaches`), named(`${ex}cs101`)),
    quad(named(`${ex}cs101`), named(`${rdf}type`), named(`${ex}Course`)),
    quad(named(`${ex}cs101`), named(`${rdfs}label`), literal('Knowledge Engineering')),
  ]
}

/** A graph with no ontology (pure ABox / no rdf:type) — exercises the fallback. */
export function noOntologyQuads() {
  const { ex } = NS
  return [
    quad(named(`${ex}a`), named(`${ex}links`), named(`${ex}b`)),
    quad(named(`${ex}b`), named(`${ex}links`), named(`${ex}c`)),
    quad(named(`${ex}a`), named(`${ex}name`), literal('A')),
  ]
}
