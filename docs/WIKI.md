# dsh-kgv — Wiki

See [Plaza terminology](../../dsh-plaza/docs/TERMINOLOGY.md) for shared terms
such as **Plaza tab**, **editor panel**, and **Card id**.

## FAQ

**What is the Knowledge Graph data view?**
It is KGV's data view in Plaza. It loads RDF, extracts classes and properties,
renders semantic levels of detail with sigma.js, and participates in Plaza's
shared context and search.

**How do I open it?**
From the chat browser tab, click **Open Plaza**, then **+** in the Plaza
header, and choose **Knowledge Graph**.

**Where do graph configurations live?**
In the **Plaza workspace** (Plaza **Settings → Workspace**). Plaza's **Open**
dialog starts there. KGV hides Plaza's **Save configuration** row.

**What RDF formats can I load?**
Turtle/N3, N-Triples, TriG, and RDF/XML (`.owl`/`.rdf`). Load an `http(s)` URL
or local path through the **RDF data** field, choose a file with **Browse
files**, import a JSON configuration through **Open**, or open a raw RDF file
through **Open**.

**Why is only the start of a large RDF file loaded?**
The Host streaming loader bounds ingestion with a quad limit. The limit is a
prefix bound: it reads from the top of the file and stops after the configured
number of triples. Offset paging and a full disk-backed index are future work
(see [`requirements/REQ-7.md`](requirements/REQ-7.md)).

**What are the semantic levels of detail?**
**Overview** summarizes classes and class-to-class relationships. **Class**
focuses on one class and its instances. **Entity** expands one entity outward
for a configurable number of hops. Breadcrumbs, ghost nodes, filters, and
slicing strategies refine the view.

**How does slicing work?**
The slicing engine applies a pure strategy (semantic, structural, summarize,
SPARQL subset, SHACL, or OWL) and returns the same render-view shape as the LOD
layer. Cluster nodes expand in place, preserving the rest of the layout.

**How do thumbnails work?**
Select a node and use **Upload image** or **URL** in its details card, or have
the agent call the `kgv_set_node_thumbnail` tool. Images are cached in the
**Thumbnails directory** (default `~/.dsh/thumbnails`, created automatically);
the directory actually used is written back to the tab record.

**How do Cards and shared search work?**
KGV registers the current view's entities/classes in `plaza.shared`.
**Ctrl+Enter** opens Plaza's shared search palette. A selected Card becomes an
overlay node whose details show its metadata and relationships; entity/class
results select or overlay a node. The overlay is session state and does not
mutate the loaded RDF graph.

**Where is the RDF source data?**
Raw RDF can live outside the Plaza workspace in the surrounding assets
directory. A configuration in the workspace can reference it with a relative
`url` (for example `../kgs/graph.ttl`) and `serverLoad: true`.

## Known limitations

- A graph configuration can only be re-imported through Plaza's **Open**;
  KGV's Save configuration row is intentionally hidden.
- The streaming loader reads a quad prefix, not an arbitrary window of the
  file.
- The supported SPARQL subset is basic graph patterns with `PREFIX`,
  `FILTER regex/equality`, and `LIMIT`/`OFFSET`; `OPTIONAL`, `UNION`, and
  aggregates are not supported.
- Card overlays are not persisted in the tab record.
- External Card reconciliation is not implemented.
- sigma.js, graphology, forceatlas2, and N3.js are loaded from CDNs; the first
  render needs network access.
- RDF data must be loadable by the browser or the Host streaming parser; a
  failed layout falls back to the circular layout.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| "Knowledge Graph" is missing from **+** | KGV or Plaza is not enabled, or the client bundle did not reload. Recompose both and hard-refresh. |
| A graph config fails to open | Check that the JSON has a supported URL field and that a relative `url` resolves against the config file's directory. |
| A local RDF path does not load | Confirm the path exists and is readable by the Host; local loads stream through the Host parser. |
| Large graph is truncated | Raise the **Quad limit (server load)**. This only extends the loaded prefix. |
| Thumbnail does not render | Check the thumbnail directory, that the image URL/upload succeeded, and the browser console for `dsh-kgv:` errors. |
| Card result does not appear | Open a Workbench or Ontology Documents tab with data loaded, or select an entity/class result instead. |
| Save configuration row is missing | Expected: KGV registers `hideConfigSave: true`. |

## Glossary

- **RDF source** — a URL, local path, or in-memory RDF document loaded as the
  graph.
- **Graph configuration** — JSON with graph metadata and an RDF source,
  imported through Plaza's **Open**.
- **Ontology** — the extracted classes, properties, hierarchy, and instance
  classification.
- **LOD** — semantic level of detail: overview, class, or entity.
- **Slice** — a subgraph produced by the slicing engine; cluster nodes can be
  expanded.
- **Entity** / **class** — a node in the RDF graph / an ontology class node.
- **Card overlay** — a searched Plaza Card merged into the rendered view as a
  temporary node.
- **Thumbnails directory** — host directory where node thumbnails are cached
  (default `~/.dsh/thumbnails`).
- **`kgvTransform`** — the Host transform that summarizes the graph as
  LLM-readable corpora.
