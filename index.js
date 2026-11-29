/**
 * dsh-kgv — Host half.
 *
 * Registers a data provider with dsh-plaza. The provider implements the
 * abstract `transform(data) -> corpora` contract that dsh-plaza defines: it
 * turns the persisted knowledge-graph summary (source URL or inline RDF,
 * entities, relations, ontology summary) into LLM-readable text. The actual
 * parsing and rendering live in the browser half, behind portable seams (see
 * client.js and the `client.*.js` chunks).
 */

export const inject = ['plaza']

function asList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.length > 0) : []
}

/** The abstract transform contract: a graph summary becomes corpora text. */
export function kgvTransform(record) {
  const data = record ?? {}
  const hasInline = typeof data.inline === 'string' && data.inline.length > 0
  const url = typeof data.url === 'string' && data.url.length > 0 ? data.url : (hasInline ? '(in-memory RDF)' : '(no RDF source)')
  const stats = data.stats ?? {}
  const entities = asList(data.entities)
  const relations = asList(data.relations)
  const edgeCount = typeof stats.edgeCount === 'number' ? stats.edgeCount : 0
  const literalCount = typeof stats.literalCount === 'number' ? stats.literalCount : 0

  const ontology = data.ontology ?? {}
  const oStats = ontology.stats ?? {}
  const classes = Array.isArray(ontology.classes) ? ontology.classes : []

  const lines = [
    `Knowledge graph from ${url}: ${entities.length} entities, ${edgeCount} edges${literalCount > 0 ? `, ${literalCount} literal values` : ''}.`,
  ]
  if (typeof oStats.classCount === 'number' && oStats.classCount > 0) {
    lines.push(`Ontology: ${oStats.classCount} classes, ${oStats.instanceCount ?? 0} instances, ${oStats.propertyCount ?? 0} properties.`)
  }
  if (entities.length > 0) lines.push(`Entities: ${entities.join(', ')}`)
  if (relations.length > 0) lines.push(`Relations: ${relations.join(', ')}`)
  if (classes.length > 0) {
    lines.push(`Classes: ${classes.map((c) => `${c.label ?? c.id} (${c.memberCount ?? 0} instances)`).join(', ')}`)
  }
  return lines.join('\n')
}

export function apply(ctx) {
  const dispose = ctx.plaza.registerProvider({
    id: 'kgv',
    label: 'Knowledge Graph',
    description: 'Load and explore RDF knowledge graphs (Turtle, N3, N-Triples) with ontology-driven summarization, semantic levels of detail, and a swappable graph engine.',
    transform: kgvTransform,
  })
  ctx.effect(() => dispose, 'kgv: plaza provider')
}
