/**
 * Places a diagram's boxes with dagre, given the size each box, edge label
 * and group name renders at (measured in the DOM by the component).
 */
import { graphlib, layout } from "@dagrejs/dagre"

export type Size = { width: number; height: number }
export type Point = { x: number; y: number }
export type Rect = Point & Size

type Input = {
  direction: "down" | "right"
  nodes: { id: string; group: string | null; size: Size }[]
  /** Edges must point at nodes in `nodes`. */
  edges: { from: string; to: string; labelSize: Size | null }[]
  /** Size of each group's name, by group name. */
  groupLabels: Map<string, Size>
}

export type Layout = Size & {
  /** Top-left corners, by node id. */
  nodes: Map<string, Rect>
  /**
   * Same order as the input edges. `points` are the corners of a route made
   * of straight runs at right angles (the component rounds the corners).
   */
  edges: { points: Point[]; label: Rect | null }[]
  /** `label` is where the group's name goes, clear of arrows and boxes. */
  groups: { name: string; rect: Rect; label: Point }[]
}

const groupId = (name: string) => `group:${name}`

export function layoutDiagram({ direction, nodes, edges, groupLabels }: Input): Layout {
  const g = new graphlib.Graph({ compound: true, multigraph: true })
  g.setGraph({ rankdir: direction === "down" ? "TB" : "LR", nodesep: 32, ranksep: 56, edgesep: 16, marginx: MARGIN, marginy: MARGIN })
  g.setDefaultEdgeLabel(() => ({}))

  for (const node of nodes) {
    g.setNode(node.id, { ...node.size })
    if (node.group !== null) {
      // dagre sizes a group's box around its nodes, leaving a gap of 20px
      // or more inside the border: enough for its name in small type.
      if (!g.hasNode(groupId(node.group))) g.setNode(groupId(node.group), {})
      g.setParent(node.id, groupId(node.group))
    }
  }
  edges.forEach((edge, i) => {
    // Labels sit beside their line (right of it, or below it when the
    // diagram runs right), so the line stays unbroken.
    g.setEdge(edge.from, edge.to, edge.labelSize ? { ...edge.labelSize, labelpos: "r", labeloffset: 6 } : {}, String(i))
  })

  layout(g)

  // dagre gives centres; the component positions by top-left corner.
  const corner = (n: { x?: number; y?: number; width?: number; height?: number }): Rect => ({
    x: (n.x ?? 0) - (n.width ?? 0) / 2,
    y: (n.y ?? 0) - (n.height ?? 0) / 2,
    width: n.width ?? 0,
    height: n.height ?? 0,
  })
  const graph = g.graph()
  const placedNodes = new Map(nodes.map((node) => [node.id, corner(g.node(node.id))]))
  const routes = routeEdges(
    direction,
    edges.map((edge, i) => ({
      from: placedNodes.get(edge.from)!,
      to: placedNodes.get(edge.to)!,
      // dagre's points start and end on the boxes' outlines; between them
      // are the bends it planned, which keep the route clear of other boxes.
      via: (g.edge(edge.from, edge.to, String(i)).points ?? []).slice(1, -1),
    }))
  )
  const placedEdges = edges.map((edge, i) => {
    const label = g.edge(edge.from, edge.to, String(i))
    return { points: routes[i]!, label: edge.labelSize ? corner(label) : null }
  })

  // A group's name goes in the first corner of its box that nothing
  // crosses: in the top-left corner, an arrow into a box at the group's
  // left edge would run straight through it.
  const obstacles = [...placedNodes.values(), ...placedEdges.flatMap((e) => (e.label ? [e.label] : []))]
  const segments = placedEdges.flatMap((e) => e.points.slice(1).map((b, i) => [e.points[i]!, b] as const))
  // Lines get a little room around the name so they don't graze it; boxes
  // don't, as the gap above a group's first row barely fits the name.
  const isClear = (p: Point, size: Size) =>
    !obstacles.some((o) => overlaps({ ...p, ...size }, o)) &&
    !segments.some(([a, b]) => segmentHitsRect(a, b, { x: p.x - 3, y: p.y - 3, width: size.width + 6, height: size.height + 6 }))
  const groupNames = [...new Set(nodes.flatMap((n) => (n.group === null ? [] : [n.group])))]
  const groupRects = new Map(groupNames.map((name) => [name, corner(g.node(groupId(name)))]))
  const groups = groupNames.map((name) => {
    const rect = groupRects.get(name)!
    const size = groupLabels.get(name) ?? { width: 0, height: 0 }
    const clearCorner = (r: Rect) => cornersOf(r, size).find((p) => isClear(p, size))
    const placed = clearCorner(rect)
    if (placed) return { name, rect, label: placed }

    // No free corner: usually a one-box-wide group with an arrow down its
    // middle. Widen it evenly until a name fits beside that arrow, unless
    // the wider box would run into boxes or groups outside it.
    const grow = Math.max(0, LABEL_INSET.x + size.width + 10 - rect.width / 2)
    const wider = { ...rect, x: rect.x - grow, width: rect.width + 2 * grow }
    const outside = [
      ...nodes.filter((n) => n.group !== name).map((n) => placedNodes.get(n.id)!),
      ...[...groupRects].filter(([other]) => other !== name).map(([, r]) => r),
    ]
    const widerCorner = outside.some((o) => overlaps(wider, o)) ? undefined : clearCorner(wider)
    if (widerCorner) return { name, rect: wider, label: widerCorner }
    // Still nothing: top-left it is. The name has a background, so it stays
    // readable over the line.
    return { name, rect, label: cornersOf(rect, size)[0]! }
  })

  // Widened groups can reach past the canvas edge: shift everything right.
  const shift = Math.max(0, MARGIN - Math.min(...groups.map((group) => group.rect.x)))
  const move = <T extends Point>(p: T): T => ({ ...p, x: p.x + shift })
  return {
    width: Math.max((graph.width ?? 0) + shift, ...groups.map((group) => group.rect.x + group.rect.width + shift + MARGIN)),
    height: graph.height ?? 0,
    nodes: new Map([...placedNodes].map(([id, r]) => [id, move(r)])),
    edges: placedEdges.map((e) => ({ points: e.points.map(move), label: e.label && move(e.label) })),
    groups: groups.map((group) => ({ name: group.name, rect: move(group.rect), label: move(group.label) })),
  }
}

const MARGIN = 2

/** Top-left, top-right, bottom-left, bottom-right, inset from r's corners. */
function cornersOf(r: Rect, size: Size): Point[] {
  const [left, right] = [r.x + LABEL_INSET.x, r.x + r.width - LABEL_INSET.x - size.width]
  const [top, bottom] = [r.y + LABEL_INSET.y, r.y + r.height - LABEL_INSET.y - size.height]
  return [{ x: left, y: top }, { x: right, y: top }, { x: left, y: bottom }, { x: right, y: bottom }]
}

/** Distance of a group's name from its box's corner. */
const LABEL_INSET = { x: 8, y: 4 }

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** Whether the segment a→b passes through r (Liang–Barsky clipping). */
function segmentHitsRect(a: Point, b: Point, r: Rect) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  let enter = 0
  let exit = 1
  for (const [p, q] of [[-dx, a.x - r.x], [dx, r.x + r.width - a.x], [-dy, a.y - r.y], [dy, r.y + r.height - a.y]] as const) {
    if (p === 0) {
      if (q < 0) return false // parallel to this side, and outside it
      continue
    }
    const t = q / p
    if (p < 0) enter = Math.max(enter, t)
    else exit = Math.min(exit, t)
    if (enter > exit) return false
  }
  return true
}

type Route = { from: Rect; to: Rect; via: Point[] }

/**
 * Turns each edge into straight runs at right angles. A route leaves the
 * middle of its box's facing side, passes through dagre's planned points,
 * and between two of them steps sideways once, partway along. Steps in the
 * same gap get separate tracks per starting point, so routes from one box
 * share a line and split, while routes from different boxes never run on
 * top of each other.
 */
function routeEdges(direction: "down" | "right", routes: Route[]): Point[][] {
  // `along` is the direction ranks follow; `across` is the one boxes in a
  // rank are spread along.
  const along = direction === "down" ? "y" : "x"
  const across = direction === "down" ? "x" : "y"
  const centre = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
  const port = (r: Rect, toward: Point): Point => {
    const c = centre(r)
    const half = (along === "y" ? r.height : r.width) / 2
    return { ...c, [along]: c[along] + (toward[along] >= c[along] ? half : -half) }
  }
  const stops = routes.map(({ from, to, via }) => {
    const start = port(from, via[0] ?? centre(to))
    const end = port(to, via.at(-1) ?? centre(from))
    return [start, ...via, end]
  })

  // Arrows arriving at the same side of a box get their own points along
  // it, in the order they come from, so they don't pile onto one point.
  // (Arrows leaving a box share its middle and split: that reads as one
  // source fanning out.)
  const arrivals = new Map<string, number[]>()
  stops.forEach((points, r) => {
    const end = points.at(-1)!
    const key = `${Math.round(end.x)},${Math.round(end.y)}`
    arrivals.set(key, [...(arrivals.get(key) ?? []), r])
  })
  for (const group of arrivals.values()) {
    if (group.length < 2) continue
    const box = routes[group[0]!]!.to
    const size = across === "x" ? box.width : box.height
    const startOf = (r: number) => stops[r]!.at(-2)![across]
    group.sort((a, b) => startOf(a) - startOf(b))
    group.forEach((r, k) => {
      const end = stops[r]!.at(-1)!
      // Spread over the middle half of the side.
      end[across] = box[across] + size / 4 + ((size / 2) * (k + 0.5)) / group.length
    })
  }

  // Every sideways step: route r, between stops i and i + 1.
  const steps = stops.flatMap((points, r) =>
    points.slice(1).flatMap((b, i) => {
      const a = points[i]!
      return Math.abs(a[across] - b[across]) < 0.5 ? [] : [{ r, i, a, b }]
    })
  )
  // Steps whose gaps and sideways spans overlap could collide: give each
  // starting point among them its own track through the shared part of the
  // gap.
  const span = (s: (typeof steps)[number], axis: "x" | "y") =>
    [Math.min(s.a[axis], s.b[axis]), Math.max(s.a[axis], s.b[axis])] as const
  const clash = (s: (typeof steps)[number], t: (typeof steps)[number]) =>
    (["x", "y"] as const).every((axis) => span(s, axis)[0] < span(t, axis)[1] && span(t, axis)[0] < span(s, axis)[1])
  const trackAt = new Map<string, number>()
  const done = new Set<(typeof steps)[number]>()
  for (const step of steps) {
    if (done.has(step)) continue
    // Grow the cluster of steps that clash with any step in it.
    const cluster = [step]
    for (let k = 0; k < cluster.length; k++) {
      for (const other of steps) if (!cluster.includes(other) && clash(cluster[k]!, other)) cluster.push(other)
    }
    cluster.forEach((s) => done.add(s))
    const lo = Math.max(...cluster.map((s) => span(s, along)[0]))
    const hi = Math.min(...cluster.map((s) => span(s, along)[1]))
    const key = (p: Point) => `${Math.round(p.x)},${Math.round(p.y)}`
    const sources = [...new Set(cluster.sort((s, t) => s.a[across] - t.a[across]).map((s) => key(s.a)))]
    for (const s of cluster) {
      const track = hi > lo ? lo + ((hi - lo) * (sources.indexOf(key(s.a)) + 1)) / (sources.length + 1) : (s.a[along] + s.b[along]) / 2
      trackAt.set(`${s.r}:${s.i}`, track)
    }
  }

  return stops.map((points, r) =>
    points.flatMap((b, i) => {
      if (i === 0) return [b]
      const a = points[i - 1]!
      const track = trackAt.get(`${r}:${i - 1}`)
      if (track === undefined) return [b]
      return [{ ...a, [along]: track }, { ...b, [along]: track }, b] as Point[]
    })
  )
}
