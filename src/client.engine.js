/**
 * dsh-kgv — `client.engine.js` (package-local chunk).
 *
 * Visual representation and rendering: the sigma.js adapter behind the
 * portable `KnowledgeGraphEngine` seam. Rendering primitives are factored out
 * as pure functions (`buildGraphology`, `layoutGraph`) so the layout/build
 * logic is unit-testable without a browser, while `createSigmaEngine` adds the
 * WebGL/canvas lifecycle (hover/click highlighting, resize, camera).
 *
 * sigma@3.0.0 bundles only the `circle` node program and the `arrow` + `line`
 * edge programs, so this adapter never relies on other node/edge types.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kgv',
  chunk: 'client.engine.js',
  factory(require) {
    // ---------------------------------------------------------------------
    // Theme helpers
    // ---------------------------------------------------------------------
    function readToken(name, fallback) {
      try {
        // DSH theme tokens live on `body` (and `body[data-ds-dark-theme]`).
        const root = (typeof document !== 'undefined' && document.body) || undefined
        if (root === undefined) return fallback
        const value = window.getComputedStyle(root).getPropertyValue(name).trim()
        return value || fallback
      } catch (error) {
        return fallback
      }
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    // ---------------------------------------------------------------------
    // Label collision-avoidance geometry (pure, unit-testable).
    // ---------------------------------------------------------------------
    function rectOverlapsCircle(box, cx, cy, r) {
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r)) return false
      const closestX = clamp(cx, box.x0, box.x1)
      const closestY = clamp(cy, box.y0, box.y1)
      const dx = cx - closestX
      const dy = cy - closestY
      return (dx * dx + dy * dy) < r * r
    }

    function rectOverlapsRect(a, b) {
      return !(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0)
    }

    // Candidate text anchors (top-left of the text, for `textAlign: 'left'` +
    // `textBaseline: 'middle'`), ordered by preference: the default (right) is
    // tried first, then top/bottom/left, then the four corners.
    function labelAnchorCandidates(node, textWidth, halfHeight, gap = 4) {
      const { x, y, r } = node
      return [
        { ax: x + r + gap, ay: y },                                     // right
        { ax: x - textWidth / 2, ay: y - r - gap - halfHeight },        // top
        { ax: x - r - gap - textWidth, ay: y },                         // left
        { ax: x - textWidth / 2, ay: y + r + gap + halfHeight },        // bottom
        { ax: x + r + gap, ay: y - r - gap - halfHeight },              // top-right
        { ax: x + r + gap, ay: y + r + gap + halfHeight },              // bottom-right
        { ax: x - r - gap - textWidth, ay: y - r - gap - halfHeight },  // top-left
        { ax: x - r - gap - textWidth, ay: y + r + gap + halfHeight },  // bottom-left
      ]
    }

    function labelBoxFor(anchor, textWidth, halfHeight, pad = 2) {
      return {
        x0: anchor.ax - pad,
        y0: anchor.ay - halfHeight,
        x1: anchor.ax + textWidth + pad,
        y1: anchor.ay + halfHeight,
      }
    }

    // Pick the first candidate whose box neither overlaps an obstacle circle
    // nor an already-placed label box; fall back to the primary (right) anchor.
    function chooseLabelAnchor(candidates, textWidth, halfHeight, pad, obstacles, taken) {
      for (let i = 0; i < candidates.length; i += 1) {
        const box = labelBoxFor(candidates[i], textWidth, halfHeight, pad)
        let collides = false
        for (let j = 0; j < obstacles.length && !collides; j += 1) {
          if (rectOverlapsCircle(box, obstacles[j].x, obstacles[j].y, obstacles[j].r + 2)) collides = true
        }
        for (let j = 0; j < taken.length && !collides; j += 1) {
          if (rectOverlapsRect(box, taken[j])) collides = true
        }
        if (!collides) return { anchor: candidates[i], box }
      }
      const fallback = candidates[0]
      return { anchor: fallback, box: labelBoxFor(fallback, textWidth, halfHeight, pad) }
    }

    // Default node-fill colors, kept fixed (not theme-derived) so nodes never
    // degrade to invisible/white on any platform or theme. The user can override
    // them through the editor's palette widget; `normalizeNodeColors` validates.
    const DEFAULT_NODE_COLORS = {
      class: '#4ade80',
      resource: '#a855f7',
      blank: '#f59e0b',
      ghost: '#94a3b8',
      cluster: '#38bdf8',
    }

    function normalizeNodeColors(colors) {
      const out = { ...DEFAULT_NODE_COLORS }
      if (colors !== null && typeof colors === 'object') {
        for (const key of Object.keys(DEFAULT_NODE_COLORS)) {
          const value = colors[key]
          if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) out[key] = value
        }
      }
      return out
    }

    // Default link (edge) colors, kept fixed + light so they read on the dark
    // background. Overridable via the editor's palette widget.
    const DEFAULT_EDGE_COLORS = {
      edge: '#b9c4d6',       // direct (relationship) edges
      aggregate: '#7cc4ff',  // class↔class / group↔group aggregated edges
      hierarchy: '#a5b4cc',  // subClassOf edges
      typeEdge: '#8b9bb4',   // rdf:type edges
      axiom: '#fbbf24',      // OWL axiom / restriction unit edges
      shape: '#34d399',      // SHACL shape / target edges
    }

    function normalizeEdgeColors(colors) {
      const out = { ...DEFAULT_EDGE_COLORS }
      if (colors !== null && typeof colors === 'object') {
        for (const key of Object.keys(DEFAULT_EDGE_COLORS)) {
          const value = colors[key]
          if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) out[key] = value
        }
      }
      return out
    }

    function palette(nodeColors = DEFAULT_NODE_COLORS, edgeColors = DEFAULT_EDGE_COLORS) {
      return {
        // Text color follows the active theme. The DSH label tokens flip with
        // `body[data-ds-dark-theme]`, so resolve them at render time — sigma.js
        // colors must be concrete, not CSS custom properties. The palette is
        // rebuilt on theme flip via the re-render observer in `client.js`.
        // Fallbacks are the dark-theme light-on-dark values, also used when no
        // DOM is present (Node tests).
        label: readToken('--dsw-alias-label-primary', '#e8edf5'),
        muted: readToken('--dsw-alias-label-secondary', '#94a3b8'),
        class: nodeColors.class,
        resource: nodeColors.resource,
        blank: nodeColors.blank,
        ghost: nodeColors.ghost,
        cluster: nodeColors.cluster,
        edge: edgeColors.edge,
        aggregate: edgeColors.aggregate,
        hierarchy: edgeColors.hierarchy,
        typeEdge: edgeColors.typeEdge,
        axiom: edgeColors.axiom,
        shape: edgeColors.shape,
      }
    }

    // ---------------------------------------------------------------------
    // Pure rendering primitives (testable without a browser)
    // ---------------------------------------------------------------------
    function nodeAttrs(node, degree, c) {
      let size
      let color
      if (node.kind === 'class') {
        size = clamp(12 + Math.sqrt(node.memberCount || 0) * 2, 13, 26)
        color = c.class
      } else if (node.kind === 'cluster') {
        size = clamp(12 + Math.sqrt(node.hiddenCount || 0) * 1.6, 13, 28)
        color = c.cluster
      } else if (node.kind === 'ghost') {
        size = 6
        color = c.ghost
      } else if (node.kind === 'blank') {
        size = clamp(6 + Math.sqrt(degree) * 1.5, 6, 14)
        color = c.blank
      } else {
        size = clamp(7 + Math.sqrt(degree) * 2, 7, 18)
        color = c.resource
      }
      if (node.context) size = Math.min(size, 13)
      if (node.isFocus) size = Math.min(30, size * 1.35)
      return { label: node.label, kind: node.kind, size, color, pillColor: color, type: 'circle' }
    }

    function edgeAttrs(edge, c) {
      if (edge.kind === 'aggregate') {
        return { label: '', kind: 'aggregate', color: c.aggregate, size: clamp(1.5 + (edge.count || 0) * 0.4, 2.5, 6), type: 'line' }
      }
      if (edge.kind === 'hierarchy') {
        return { label: '', kind: 'hierarchy', color: c.hierarchy, size: 1.4, type: 'line' }
      }
      if (edge.kind === 'type') {
        return { label: '', kind: 'type', color: c.typeEdge, size: 0.9, type: 'line' }
      }
      if (edge.kind === 'axiom') {
        return { label: '', kind: 'axiom', color: c.axiom, size: 1.6, type: 'line' }
      }
      if (edge.kind === 'shape') {
        return { label: '', kind: 'shape', color: c.shape, size: 1.4, type: 'line' }
      }
      // Direct edges carry no label by default (labels are shown only in
      // multi-select mode via the edgeReducer). The predicate + count are
      // retained so the reducer can reconstruct "pred" or "×N" on demand.
      return {
        label: '', kind: 'direct', color: c.edge, size: 1.2, type: 'arrow',
        relationLabel: edge.label, count: edge.count ?? 1, predicate: edge.predicate,
      }
    }

    /** Build a graphology `MultiDirectedGraph` from a semantic render view. */
    function buildGraphology(view, deps, c) {
      const g = new deps.MultiDirectedGraph()
      const degree = new Map()
      for (const e of view.edges) {
        degree.set(e.source, (degree.get(e.source) || 0) + 1)
        degree.set(e.target, (degree.get(e.target) || 0) + 1)
      }
      for (const node of view.nodes) {
        g.addNode(node.id, nodeAttrs(node, degree.get(node.id) || 0, c))
      }
      for (const e of view.edges) {
        if (!g.hasNode(e.source) || !g.hasNode(e.target)) continue
        g.addEdgeWithKey(e.id, e.source, e.target, edgeAttrs(e, c))
      }
      return g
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

    /** Seed a circular layout, then refine with forceAtlas2 (fallback to circular). */
    function layoutGraph(g, deps, options = {}) {
      seedCircular(g)
      const seed = options.seed
      const fixed = options.fixed
      if (seed !== null && typeof seed === 'object' && typeof seed.get === 'function') {
        for (const [id, pos] of seed) {
          if (g.hasNode(id) && pos !== null && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
            g.setNodeAttribute(id, 'x', pos.x)
            g.setNodeAttribute(id, 'y', pos.y)
          }
        }
      }
      try {
        if (deps !== null && typeof deps.forceAtlas2?.assign === 'function') {
          deps.forceAtlas2.assign(g, {
            iterations: options.iterations ?? 150,
            settings: options.settings ?? { gravity: 1, scalingRatio: 10, slowDown: 1, strongGravityMode: true, barnesHutOptimize: false },
          })
        }
        // Restore pinned positions after layout so expanding a cluster preserves
        // the rest of the graph while new nodes settle around it.
        if (fixed !== null && typeof fixed === 'object' && typeof fixed.forEach === 'function' && seed !== null && typeof seed === 'object' && typeof seed.get === 'function') {
          for (const id of fixed) {
            const pos = seed.get(id)
            if (pos !== undefined && g.hasNode(id) && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
              g.setNodeAttribute(id, 'x', pos.x)
              g.setNodeAttribute(id, 'y', pos.y)
            }
          }
        }
        if (!positionsValid(g)) seedCircular(g)
      } catch (error) {
        console.warn('dsh-kgv: forceAtlas2 layout failed, keeping circular layout', error)
      }
    }

    // ---------------------------------------------------------------------
    // sigma.js engine (browser lifecycle)
    // ---------------------------------------------------------------------
    function createSigmaEngine(container, handlers = {}, options = {}) {
      const loadDeps = options.loadDeps
      let sigma = null
      let graph = null
      let deps = null
      let depsLoading = null
      let hovered = null
      let pinned = null
      let viewFocus = null
      let selection = new Set()
      let forcedNodes = new Set()
      // Collision-avoidance state for node labels, rebuilt once per render
      // frame (see the `defaultDrawNodeLabel` override below).
      let labelFrameDirty = true
      let screenNodes = []
      let placedLabels = []
      let nodeColors = normalizeNodeColors(options.colors)
      let edgeColors = normalizeEdgeColors(options.edgeColors)
      let thumbnails = {}
      const thumbnailImages = new Map()
      let thumbDrawLogged = false
      let disposed = false
      let renderSeq = 0
      let resizeObserver = null

      // Track modifier keys from the DOM so multi-select works regardless of
      // whether sigma forwards the original MouseEvent on clickNode.
      const modifiers = { shift: false, ctrl: false, meta: false, alt: false }
      function onModifierKey(event) {
        modifiers.shift = event.shiftKey === true
        modifiers.ctrl = event.ctrlKey === true
        modifiers.meta = event.metaKey === true
        modifiers.alt = event.altKey === true
      }
      function onModifierBlur() {
        modifiers.shift = false
        modifiers.ctrl = false
        modifiers.meta = false
        modifiers.alt = false
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('keydown', onModifierKey)
        window.addEventListener('keyup', onModifierKey)
        window.addEventListener('blur', onModifierBlur)
      }

      function ensureDeps() {
        if (typeof loadDeps !== 'function') return Promise.reject(new Error('dsh-kgv: engine has no dependency loader'))
        if (depsLoading === null) {
          depsLoading = Promise.resolve()
            .then(loadDeps)
            .then((loaded) => { deps = loaded; return loaded })
            .catch((error) => { depsLoading = null; throw error })
        }
        return depsLoading
      }

      /** Draw a white lighting halo around a node (focused-node highlight). */
      function drawAura(context, node) {
        const base = Number.isFinite(node.size) ? node.size : 6
        const halo = base * 2 + 12
        const edge = Math.max(0.05, Math.min(0.95, base / halo))
        context.save()
        const gradient = context.createRadialGradient(node.x, node.y, 0, node.x, node.y, halo)
        gradient.addColorStop(0, 'rgba(255,255,255,0)')
        gradient.addColorStop(edge, 'rgba(255,255,255,0.7)')
        gradient.addColorStop(1, 'rgba(255,255,255,0)')
        context.fillStyle = gradient
        context.beginPath()
        context.arc(node.x, node.y, halo, 0, Math.PI * 2)
        context.fill()
        context.restore()
      }

      // Fill the hovered label's pill with the node's own color and keep the
      // label name white (sigma's default hard-codes a white pill). The focused
      // node (view focus) instead gets a glowing aura so it is easy to spot.
      function drawNodeHover(context, node, settings) {
        const key = node.key ?? node.id
        if (viewFocus !== null && key === viewFocus) {
          drawAura(context, node)
          return
        }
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

      function focusNode() {
        return hovered !== null ? hovered : pinned
      }

      function isAdditiveModifier(event) {
        const dom = event && (event.original || event.event)
        if (dom && (dom.shiftKey === true || dom.ctrlKey === true || dom.metaKey === true)) return true
        return modifiers.shift || modifiers.ctrl || modifiers.meta
      }

      /** Force the focused + selected nodes' labels to always render. */
      function applyForcedLabels() {
        if (graph === null) return
        const want = new Set()
        const focused = focusNode()
        if (focused !== null) want.add(focused)
        if (viewFocus !== null) want.add(viewFocus)
        for (const id of selection) want.add(id)
        for (const id of forcedNodes) {
          if (!want.has(id)) { try { graph.setNodeAttribute(id, 'forceLabel', false) } catch (error) { /* noop */ } }
        }
        for (const id of want) {
          if (!forcedNodes.has(id)) { try { graph.setNodeAttribute(id, 'forceLabel', true) } catch (error) { /* noop */ } }
        }
        forcedNodes = want
      }

      function applyHighlight() {
        if (sigma === null || graph === null) return
        try {
          const c = palette(nodeColors, edgeColors)
          const focused = focusNode()
          if (selection.size > 0) {
            // Multi-select mode: emphasize selected nodes and label the
            // relationships between selected pairs (count when parallel).
            sigma.setSetting('nodeReducer', (node, data) => {
              if (selection.has(node)) return { ...data, zIndex: 30, size: Math.max(7, (data.size || 6) * 1.2) }
              return { ...data, color: c.muted, size: Math.max(2, (data.size || 6) * 0.5) }
            })
            sigma.setSetting('edgeReducer', (edge, data) => {
              const ext = graph.extremities(edge)
              if (data.kind === 'direct' && selection.has(ext[0]) && selection.has(ext[1])) {
                const count = data.count ?? 1
                return {
                  ...data,
                  color: c.edge,
                  size: Math.max(2, (data.size || 1.5) * 1.5),
                  label: count > 1 ? `×${count}` : (data.relationLabel ?? ''),
                }
              }
              return { ...data, color: c.muted, size: 0.5, label: '' }
            })
          } else if (focused !== null) {
            // Single focus (hover/pin): neighbourhood highlight, no edge labels.
            sigma.setSetting('nodeReducer', (node, data) => {
              if (node === focused) return { ...data, zIndex: 20, size: Math.min(30, (data.size || 6) * 1.3) }
              if (graph.hasEdge(focused, node) || graph.hasEdge(node, focused)) return { ...data, zIndex: 10, size: Math.max(5, (data.size || 6) * 1.1) }
              return { ...data, color: c.muted, label: '', size: Math.max(2, (data.size || 6) * 0.55) }
            })
            sigma.setSetting('edgeReducer', (edge, data) => {
              const ext = graph.extremities(edge)
              if (ext[0] === focused || ext[1] === focused) return { ...data, size: Math.max(1.5, (data.size || 1.5) * 1.5) }
              return { ...data, color: c.muted, size: 0.5 }
            })
          } else {
            // Default: node labels only — relationship labels stay hidden
            // (edgeAttrs already sets `label: ''` for every edge).
            sigma.setSetting('nodeReducer', null)
            sigma.setSetting('edgeReducer', null)
          }
          applyForcedLabels()
          sigma.refresh()
        } catch (error) {
          console.warn('dsh-kgv: highlight failed', error)
        }
      }

      function setSelection(ids) {
        selection = new Set(Array.isArray(ids) ? ids : [])
        applyHighlight()
      }

      function setColors(colors) {
        nodeColors = normalizeNodeColors(colors)
        if (graph === null) return
        const c = palette(nodeColors, edgeColors)
        graph.forEachNode((node, attrs) => {
          if (typeof attrs.kind !== 'string') return
          let color = c.resource
          if (attrs.kind === 'class') color = c.class
          else if (attrs.kind === 'cluster') color = c.cluster
          else if (attrs.kind === 'ghost') color = c.ghost
          else if (attrs.kind === 'blank') color = c.blank
          try {
            graph.setNodeAttribute(node, 'color', color)
            graph.setNodeAttribute(node, 'pillColor', color)
          } catch (error) { /* noop */ }
        })
        applyHighlight()
      }

      function setEdgeColors(colors) {
        edgeColors = normalizeEdgeColors(colors)
        if (graph === null) return
        const c = palette(nodeColors, edgeColors)
        graph.forEachEdge((edge, attrs) => {
          let color = c.edge
          if (attrs.kind === 'aggregate') color = c.aggregate
          else if (attrs.kind === 'hierarchy') color = c.hierarchy
          else if (attrs.kind === 'type') color = c.typeEdge
          else if (attrs.kind === 'axiom') color = c.axiom
          else if (attrs.kind === 'shape') color = c.shape
          try { graph.setEdgeAttribute(edge, 'color', color) } catch (error) { /* noop */ }
        })
        applyHighlight()
      }

      // --- Node thumbnails (drawn on a 2D overlay canvas) -------------------
      let thumbnailOverlay = null

      function ensureThumbnailOverlay() {
        if (container === null || typeof document === 'undefined') return null
        // sigma.kill() removes *every* child of the container (including this
        // overlay) whenever the graph is re-rendered, so a previously-created
        // overlay can be left detached from the DOM. Detect that and (re)create
        // it — otherwise thumbnails are drawn onto an invisible, orphaned
        // canvas after the first navigation.
        if (
          thumbnailOverlay !== null &&
          thumbnailOverlay.parentNode !== null &&
          thumbnailOverlay.parentNode === container
        ) {
          return thumbnailOverlay
        }
        if (thumbnailOverlay !== null && thumbnailOverlay.parentNode !== null) {
          try { thumbnailOverlay.parentNode.removeChild(thumbnailOverlay) } catch (error) { /* noop */ }
        }
        thumbnailOverlay = document.createElement('canvas')
        thumbnailOverlay.style.position = 'absolute'
        thumbnailOverlay.style.top = '0'
        thumbnailOverlay.style.left = '0'
        thumbnailOverlay.style.pointerEvents = 'none'
        // Above sigma's WebGL/label canvases so the image isn't hidden behind
        // the node's colored circle.
        thumbnailOverlay.style.zIndex = '10'
        container.appendChild(thumbnailOverlay)
        return thumbnailOverlay
      }

      function loadThumbnailImage(src) {
        if (thumbnailImages.has(src)) return
        if (typeof Image === 'undefined') return
        const img = new Image()
        // No crossOrigin: the thumbnail overlay is never read back (toDataURL),
        // so drawing a cross-origin image is fine (it only "taints" the canvas,
        // which we don't export). This lets any public image URL work, exactly
        // like the plain <img> preview in the inspector card.
        const entry = { img, loaded: false }
        thumbnailImages.set(src, entry)
        img.onload = () => { entry.loaded = true; drawThumbnails() }
        img.onerror = () => { console.warn('dsh-kgv: thumbnail image failed to load', src); thumbnailImages.delete(src) }
        img.src = src
      }

      function drawThumbnails() {
        if (sigma === null || graph === null) return
        const overlayCanvas = ensureThumbnailOverlay()
        if (overlayCanvas === null) return
        const rect = container.getBoundingClientRect()
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
        const width = Math.max(1, Math.floor(rect.width))
        const height = Math.max(1, Math.floor(rect.height))
        if (overlayCanvas.width !== Math.floor(width * dpr) || overlayCanvas.height !== Math.floor(height * dpr)) {
          overlayCanvas.width = Math.floor(width * dpr)
          overlayCanvas.height = Math.floor(height * dpr)
          overlayCanvas.style.width = `${width}px`
          overlayCanvas.style.height = `${height}px`
        }
        const g = overlayCanvas.getContext('2d')
        if (g === null) return
        g.setTransform(dpr, 0, 0, dpr, 0, 0)
        g.clearRect(0, 0, width, height)

        for (const nodeId of Object.keys(thumbnails)) {
          if (!graph.hasNode(nodeId)) continue
          const thumb = thumbnails[nodeId]
          if (thumb === null || typeof thumb !== 'object') continue
          const entry = thumbnailImages.get(thumb.src)
          if (entry === undefined || entry.loaded !== true) continue
          const raw = sigma.getNodeDisplayData(nodeId)
          if (raw === undefined || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) continue
          // sigma's getNodeDisplayData returns GRAPH coordinates + raw size;
          // convert to viewport coordinates and scale the radius for the camera.
          let position
          try { position = sigma.framedGraphToViewport({ x: raw.x, y: raw.y }) } catch (error) { continue }
          if (position === undefined || !Number.isFinite(position.x) || !Number.isFinite(position.y)) continue
          const scaledSize = typeof sigma.scaleSize === 'function' ? sigma.scaleSize(raw.size) : raw.size
          const radius = Math.max(4, Number.isFinite(scaledSize) ? scaledSize : (raw.size || 6))
          const offsetX = Number.isFinite(thumb.offsetX) ? thumb.offsetX : 0
          const offsetY = Number.isFinite(thumb.offsetY) ? thumb.offsetY : 0
          const cx = position.x + offsetX
          const cy = position.y + offsetY

          // Ring color = the node's own fill color (the color the user set for
          // that node type in the palette), so the thumbnail keeps the node's
          // color identity instead of a fixed light ring.
          const ringColor = typeof raw.color === 'string' && raw.color !== '' ? raw.color : '#e8edf5'

          try {
            // "Cover" crop: scale the source up/down so it fills the circle
            // while preserving aspect ratio (no horizontal/vertical stretch),
            // then clip to the circle. The image stays centered on the node.
            const iw = entry.img.naturalWidth || entry.img.width || 1
            const ih = entry.img.naturalHeight || entry.img.height || 1
            const cover = Math.max((radius * 2) / iw, (radius * 2) / ih)
            const dw = iw * cover
            const dh = ih * cover

            g.save()
            g.beginPath()
            g.arc(cx, cy, radius, 0, Math.PI * 2)
            g.closePath()
            g.clip()
            g.drawImage(entry.img, cx - dw / 2, cy - dh / 2, dw, dh)
            g.restore()

            // Thin, equal-width ring drawn just inside the circle boundary.
            const ringWidth = 2
            g.beginPath()
            g.arc(cx, cy, Math.max(1, radius - ringWidth / 2), 0, Math.PI * 2)
            g.lineWidth = ringWidth
            g.strokeStyle = ringColor
            g.stroke()
            if (!thumbDrawLogged) {
              thumbDrawLogged = true
              console.info('dsh-kgv: thumbnail rendered for node', nodeId, `@(${Math.round(cx)},${Math.round(cy)}) r=${Math.round(radius)}`)
            }
          } catch (error) { /* skip this thumbnail on any draw error */ }
        }
      }

      function setThumbnails(map) {
        thumbnails = (map !== null && typeof map === 'object') ? map : {}
        for (const thumb of Object.values(thumbnails)) {
          if (thumb !== null && typeof thumb === 'object' && typeof thumb.src === 'string' && thumb.src !== '') {
            loadThumbnailImage(thumb.src)
          }
        }
        drawThumbnails()
      }

      // -------------------------------------------------------------------
      // Collision-aware node label placement.
      //
      // sigma's built-in `defaultDrawNodeLabel` pins every label hard to the
      // RIGHT of its node (`x + size + 3`), so neighbouring nodes and labels
      // can overlap no matter how much the label grid reduces the label count.
      // We replace it with a placer that tries a small set of anchor offsets
      // (right first, then top/bottom/left, then the four corners) and keeps
      // the first that does not overlap another node's circle or a label that
      // was already placed this frame. The candidate state is rebuilt lazily on
      // the first label of each render frame, so it tracks pan/zoom and stays
      // cheap even while the camera is animating.
      // -------------------------------------------------------------------

      function labelFillStyle(settings, data) {
        const lc = settings && settings.labelColor
        if (lc && lc.attribute) return data[lc.attribute] || lc.color || '#000'
        return (lc && lc.color) || '#000'
      }

      function computeScreenNodes() {
        const nodes = []
        if (sigma === null || graph === null) return nodes
        let width = 0
        let height = 0
        try {
          const dims = sigma.getDimensions()
          width = dims.width || 0
          height = dims.height || 0
        } catch (error) { /* noop */ }
        const margin = 400
        graph.forEachNode((id) => {
          try {
            const raw = sigma.getNodeDisplayData(id)
            if (raw === undefined || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return
            const p = sigma.framedGraphToViewport({ x: raw.x, y: raw.y })
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return
            if (p.x < -margin || p.x > width + margin || p.y < -margin || p.y > height + margin) return
            const r = typeof sigma.scaleSize === 'function' ? sigma.scaleSize(raw.size) : raw.size
            nodes.push({ id, x: p.x, y: p.y, r: Math.max(0, Number.isFinite(r) ? r : 0) })
          } catch (error) { /* skip this node */ }
        })
        return nodes
      }

      function rebuildLabelFrame() {
        screenNodes = computeScreenNodes()
        placedLabels = []
        labelFrameDirty = false
      }

      function drawNodeLabel(context, data, settings) {
        const label = typeof data.label === 'string' ? data.label : ''
        if (label === '') return
        const labelSize = settings.labelSize ?? 14
        const labelFont = settings.labelFont ?? 'Arial'
        const labelWeight = settings.labelWeight ?? 'normal'
        const fillStyle = labelFillStyle(settings, data)

        if (sigma === null || graph === null) {
          // No engine yet (defensive): fall back to sigma's default placement.
          context.fillStyle = fillStyle
          context.font = `${labelWeight} ${labelSize}px ${labelFont}`
          context.fillText(label, data.x + (Number.isFinite(data.size) ? data.size : 0) + 3, data.y + labelSize / 3)
          return
        }

        if (labelFrameDirty) rebuildLabelFrame()

        context.font = `${labelWeight} ${labelSize}px ${labelFont}`
        const textWidth = context.measureText(label).width || 0
        const pad = 2
        const halfHeight = labelSize * 0.6 + pad
        const r = Math.max(0, Number.isFinite(data.size) ? data.size : 0)
        const selfId = data.key ?? data.id

        const candidates = labelAnchorCandidates({ x: data.x, y: data.y, r }, textWidth, halfHeight, 4)
        const obstacles = []
        for (let i = 0; i < screenNodes.length; i += 1) {
          if (screenNodes[i].id !== selfId) obstacles.push(screenNodes[i])
        }

        const { anchor, box } = chooseLabelAnchor(candidates, textWidth, halfHeight, pad, obstacles, placedLabels)
        placedLabels.push(box)

        context.fillStyle = fillStyle
        context.textAlign = 'left'
        context.textBaseline = 'middle'
        context.fillText(label, anchor.ax, anchor.ay)
      }

      function settings() {
        const c = palette(nodeColors, edgeColors)
        // Customize sigma's built-in arrow program so the arrow head is larger
        // relative to the (now thinner) direct line, making direction readable
        // without the arrow overwhelming the nodes.
        const edgeProgramClasses = {}
        if (deps !== null && typeof deps.createEdgeArrowProgram === 'function') {
          edgeProgramClasses.arrow = deps.createEdgeArrowProgram({
            lengthToThicknessRatio: 4,
            widenessToThicknessRatio: 3,
          })
        }
        return {
          defaultNodeType: 'circle',
          defaultEdgeType: 'arrow',
          defaultDrawNodeHover: drawNodeHover,
          defaultDrawNodeLabel: drawNodeLabel,
          renderLabels: true,
          renderEdgeLabels: true,
          labelColor: { color: c.label },
          labelSize: 13,
          labelWeight: 'bold',
          edgeLabelColor: { color: c.label },
          edgeLabelSize: 11,
          edgeLabelWeight: 'bold',
          minEdgeThickness: 1.0,
          minCameraRatio: 0.2,
          maxCameraRatio: 6,
          // Feathered borders: anti-alias the node and edge edges for smoother
          // lines (sigma's default `1`, restored from the previous `0`).
          antiAliasingFeather: 1,
          // Reduce overlapping label clutter: a coarser label grid cell means
          // sigma keeps at most one label per 150px screen cell at the current
          // zoom (focused/selected-node labels are still forced via `forceLabel`).
          labelGridCellSize: 150,
          labelRenderedSizeThreshold: 6,
          enableEdgeEvents: false,
          ...(Object.keys(edgeProgramClasses).length > 0 ? { edgeProgramClasses } : {}),
        }
      }

      function bindEvents() {
        sigma.on('enterNode', ({ node }) => { hovered = node; applyHighlight(); if (handlers.onNodeHover) handlers.onNodeHover(node) })
        sigma.on('leaveNode', () => { hovered = null; applyHighlight() })
        sigma.on('clickNode', (event) => {
          const node = event.node
          if (isAdditiveModifier(event)) {
            if (handlers.onNodeClick) handlers.onNodeClick(node, { additive: true })
            return
          }
          pinned = pinned === node ? null : node
          applyHighlight()
          if (handlers.onNodeClick) handlers.onNodeClick(pinned, { additive: false })
        })
        sigma.on('doubleClickNode', (event) => {
          // Stop sigma's default double-click zoom: double-click is reserved for
          // drilling into the node's next level of detail.
          if (event !== null && typeof event.preventSigmaDefault === 'function') event.preventSigmaDefault()
          if (handlers.onNodeDoubleClick) handlers.onNodeDoubleClick(event.node)
        })
        sigma.on('clickStage', () => { pinned = null; applyHighlight(); if (handlers.onStageClick) handlers.onStageClick() })
        sigma.on('afterRender', () => { labelFrameDirty = true; drawThumbnails() })
      }

      function fit() {
        if (sigma === null) return
        try {
          sigma.getCamera().animatedReset({ duration: 350 })
        } catch (error) {
          try { sigma.refresh() } catch (error2) { /* noop */ }
        }
      }

      /** Capture the current graph node coordinates (for layout-preserving expansion). */
      function getNodePositions() {
        const out = new Map()
        if (graph === null) return out
        graph.forEachNode((id, attrs) => {
          if (Number.isFinite(attrs.x) && Number.isFinite(attrs.y)) out.set(id, { x: attrs.x, y: attrs.y })
        })
        return out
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

      async function render(view, opts = {}) {
        const seq = ++renderSeq
        await ensureDeps()
        if (disposed || seq !== renderSeq) return
        if (sigma !== null) {
          try { sigma.kill() } catch (error) { /* noop */ }
          sigma = null
          // sigma.kill() just detached the thumbnail overlay canvas from the
          // DOM; drop the reference so ensureThumbnailOverlay() recreates it
          // attached to the (rebuilt) sigma layers below.
          thumbnailOverlay = null
        }
        graph = buildGraphology(view, deps, palette(nodeColors, edgeColors))
        layoutGraph(graph, deps, { seed: opts.seed ?? null, fixed: opts.fixed ?? null })
        forcedNodes = new Set()
        // Reset label-placement state: it is recomputed against the new graph
        // and camera on the next render frame.
        labelFrameDirty = true
        screenNodes = []
        placedLabels = []
        // Clear stale interaction state from the previous view (a pinned/hovered
        // node may not exist in the freshly-built graph after navigation).
        pinned = null
        hovered = null
        // Mark the view's focus node (isFocus) so sigma draws its aura via
        // defaultDrawNodeHover, making it easy to spot among many nodes.
        const focusNode = (view.nodes ?? []).find((n) => n.isFocus === true)
        viewFocus = focusNode !== undefined ? focusNode.id : null
        if (viewFocus !== null && graph.hasNode(viewFocus)) {
          graph.setNodeAttribute(viewFocus, 'highlighted', true)
        }
        sigma = new deps.Sigma(graph, container, settings())
        bindEvents()
        observeResize()
        fit()
        drawThumbnails()
        // The constructor's own render runs while the `sigma` closure is still
        // null (so labels use the fallback path). Schedule one more render now
        // that the instance is assigned so the collision-aware placer runs even
        // when `fit()` leaves the camera unchanged (no animation frames).
        sigma.scheduleRender()
      }

      /** Render the current view to a PNG data URL (via @sigma/export-image). */
      async function capture() {
        await ensureDeps()
        if (sigma === null) throw new Error('dsh-kgv: no graph rendered')
        if (typeof deps.drawOnCanvas !== 'function') throw new Error('dsh-kgv: image export is not available')
        const width = container.clientWidth || 0
        const height = container.clientHeight || 0
        const options = width > 0 && height > 0 ? { width, height } : {}
        const canvas = await deps.drawOnCanvas(sigma, options)
        return canvas.toDataURL('image/png')
      }

      function destroy() {
        disposed = true
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('keydown', onModifierKey)
          window.removeEventListener('keyup', onModifierKey)
          window.removeEventListener('blur', onModifierBlur)
        }
        if (resizeObserver !== null) { try { resizeObserver.disconnect() } catch (error) { /* noop */ } resizeObserver = null }
        if (sigma !== null) { try { sigma.kill() } catch (error) { /* noop */ } sigma = null }
        if (thumbnailOverlay !== null && thumbnailOverlay.parentNode !== null) {
          try { thumbnailOverlay.parentNode.removeChild(thumbnailOverlay) } catch (error) { /* noop */ }
        }
        thumbnailOverlay = null
        thumbnailImages.clear()
        thumbnails = {}
        graph = null
        hovered = null
        pinned = null
        viewFocus = null
        selection = new Set()
        forcedNodes = new Set()
        labelFrameDirty = true
        screenNodes = []
        placedLabels = []
      }

      return { render, fit, destroy, setSelection, setColors, setEdgeColors, setThumbnails, capture, getNodePositions }
    }

    const KG_ENGINE_REGISTRY = { sigma: createSigmaEngine }

    return {
      readToken,
      DEFAULT_NODE_COLORS,
      normalizeNodeColors,
      DEFAULT_EDGE_COLORS,
      normalizeEdgeColors,
      palette,
      nodeAttrs,
      edgeAttrs,
      buildGraphology,
      seedCircular,
      positionsValid,
      layoutGraph,
      createSigmaEngine,
      rectOverlapsCircle,
      rectOverlapsRect,
      labelAnchorCandidates,
      labelBoxFor,
      chooseLabelAnchor,
      KG_ENGINE_REGISTRY,
    }
  },
})
