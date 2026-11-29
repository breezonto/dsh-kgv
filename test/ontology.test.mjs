/**
 * dsh-kgv — ontology layer unit tests (client.ontology.js).
 *
 * Verifies class/property detection, instance membership, class hierarchy,
 * transitive closure, and label resolution.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { loadModule } from './harness/load-chunk.mjs'
import { universityQuads, noOntologyQuads, NS } from './fixtures.mjs'

const rdf = loadModule('client.rdf.js')
const ontologyMod = loadModule('client.ontology.js')
const { buildOntology, labelOf, allInstancesOf, classHierarchy, hasAnyClass } = ontologyMod
const { ex } = NS

const kg = rdf.buildKnowledgeGraph(universityQuads())
const ontology = buildOntology(kg)

test('detects classes and properties', () => {
  for (const name of ['Person', 'Student', 'Professor', 'Course']) {
    assert.ok(ontology.classIds.has(`${ex}${name}`), `${name} should be a class`)
  }
  for (const name of ['teaches', 'enrolledIn', 'knows']) {
    assert.ok(ontology.propertyIds.has(`${ex}${name}`), `${name} should be a property`)
  }
  assert.equal(ontology.stats.classCount, 4)
  assert.equal(ontology.stats.propertyCount, 3)
})

test('classifies instances via rdf:type', () => {
  assert.equal(ontology.classOf.get(`${ex}alice`), `${ex}Student`)
  assert.equal(ontology.classOf.get(`${ex}carol`), `${ex}Professor`)
  assert.equal(ontology.stats.instanceCount, 4)
  assert.deepEqual([...ontology.instancesOf.get(`${ex}Student`)].sort(), [`${ex}alice`, `${ex}bob`].sort())
})

test('builds the subClassOf hierarchy', () => {
  assert.deepEqual([...ontology.subclassOf.get(`${ex}Student`)], [`${ex}Person`])
  assert.deepEqual([...ontology.superclassOf.get(`${ex}Person`)].sort(), [`${ex}Professor`, `${ex}Student`].sort())

  const hierarchy = classHierarchy(ontology)
  assert.deepEqual(hierarchy.roots, [`${ex}Course`, `${ex}Person`].sort())
  assert.deepEqual(hierarchy.children.get(`${ex}Person`).sort(), [`${ex}Professor`, `${ex}Student`].sort())
})

test('transitive allInstancesOf includes subclass instances', () => {
  assert.deepEqual([...allInstancesOf(ontology, `${ex}Person`)].sort(), [`${ex}alice`, `${ex}bob`, `${ex}carol`].sort())
  assert.deepEqual([...allInstancesOf(ontology, `${ex}Course`)], [`${ex}cs101`])
})

test('labelOf prefers rdfs:label then the raw label', () => {
  assert.equal(labelOf(ontology, `${ex}alice`), 'Alice')
  assert.equal(labelOf(ontology, `${ex}Course`), 'uni:Course')
})

test('hasAnyClass is false for a graph with no ontology', () => {
  const bareKg = rdf.buildKnowledgeGraph(noOntologyQuads())
  const bareOntology = buildOntology(bareKg)
  assert.equal(hasAnyClass(bareOntology), false)
  assert.equal(bareOntology.stats.classCount, 0)
  assert.equal(bareOntology.stats.instanceCount, 0)
})
