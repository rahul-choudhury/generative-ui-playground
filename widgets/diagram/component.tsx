import { ArrowRightIcon } from "@phosphor-icons/react"
import { Button, Card, Input, Popover, PopoverContent, PopoverTrigger, Skeleton } from "@rahul-choudhury/ui/components"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type SubmitEvent } from "react"
import type { WidgetProps } from "../define"
import { asArray, asObject, asString } from "../partial"
import styles from "./diagram.module.css"
import type { DiagramArgs } from "./definition"
import { layoutDiagram, type Point, type Size } from "./layout"

type Node = DiagramArgs["nodes"][number]
type Edge = DiagramArgs["edges"][number]

/**
 * Titles of diagrams whose streaming view was just on screen. The widget
 * host renders the streaming view and the finished diagram as different
 * components; this tells the finished one to play its reveal, while a
 * diagram loaded from history appears fully drawn.
 */
const justStreamed = new Set<string>()

/**
 * Boxes and arrows, placed by dagre. Boxes are HTML (so text wraps and uses
 * the app's fonts), measured, then laid out; arrows are SVG underneath.
 * Clicking a box opens a panel beside it with its detail and a field to ask
 * for a change to it, sent as their next message.
 */
export function Diagram({ args, respond, canRespond }: WidgetProps<DiagramArgs, undefined>) {
  const [selected, setSelected] = useState<string | null>(null)
  const [reveal] = useState(() => justStreamed.delete(args.title))
  return (
    <DiagramLayout
      title={args.title}
      direction={args.direction}
      nodes={args.nodes}
      edges={args.edges}
      reveal={reveal}
      selected={selected}
      onSelectedChange={setSelected}
      panel={(node) => (
        <NodePanel
          node={node}
          onAsk={
            canRespond
              ? (request) => {
                  setSelected(null)
                  respond(`About "${node.label}" in the diagram: ${request}`)
                }
              : undefined
          }
        />
      )}
    />
  )
}

/**
 * While arguments stream: the card, its title and a ghost diagram, with a
 * count of what has arrived. Nothing is laid out until the whole diagram is
 * in, because a graph layout can move every box when one arrow arrives.
 */
export function DiagramPending({ partial, interrupted = false }: { partial: unknown; interrupted?: boolean }) {
  const args = asObject(partial)
  const title = asString(args.title)
  // The title is complete once the next field has started.
  const titleDone = "direction" in args
  const boxes = asArray(args.nodes).map(asObject).filter((n) => asString(n.id) && asString(n.label)).length
  const connections = asArray(args.edges).map(asObject).filter((e) => asString(e.from) && asString(e.to)).length

  useEffect(() => {
    if (title && titleDone && !interrupted) justStreamed.add(title)
  }, [title, titleDone, interrupted])

  const progress =
    boxes === 0 ? "Drawing diagram" : `${count(boxes, "box", "boxes")}${connections > 0 ? ` · ${count(connections, "connection", "connections")}` : ""}`

  return (
    <Card
      className={styles.card}
      role="region"
      aria-label={title ?? "Diagram"}
      aria-busy={!interrupted || undefined}
    >
      <Head title={title} />
      <div className={styles.scroller}>
        <div className={styles.canvas} style={{ height: GHOST_HEIGHT }}>
          <Ghost progress={progress} />
        </div>
      </div>
    </Card>
  )
}

/** The streaming view before anything has arrived: same card, same size. */
export function DiagramSkeleton() {
  return <DiagramPending partial={undefined} />
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function Head({ title }: { title: string | undefined }) {
  return (
    <div className={styles.head}>
      {title !== undefined ? <h3 className={styles.title}>{title}</h3> : <Skeleton className={styles.titleSkeleton} />}
    </div>
  )
}

/**
 * Height of the ghost diagram: three boxes, two rank gaps, a group's
 * padding, and the progress line under it. The finished diagram starts
 * from this height, so the card doesn't jump when it takes over.
 */
const GHOST_HEIGHT = 36 * 3 + 56 * 2 + 20 + 20 + 32

/**
 * Stands in for the diagram while it streams: a box, then two in a group,
 * joined by lines, at the real sizes and spacing, with what has arrived
 * so far underneath.
 */
function Ghost({ progress }: { progress?: string }) {
  return (
    <div className={styles.ghost}>
      <Skeleton className={styles.ghostBox} style={{ width: "7rem" }} aria-hidden />
      <span className={styles.ghostLine} aria-hidden />
      <div className={styles.ghostGroup} aria-hidden>
        <Skeleton className={styles.ghostBox} style={{ width: "9rem" }} />
        <span className={styles.ghostLine} />
        <Skeleton className={styles.ghostBox} style={{ width: "6.5rem" }} />
      </div>
      {progress !== undefined && (
        <p className={styles.progress} aria-live="polite">
          {progress}
        </p>
      )}
    </div>
  )
}

type LayoutProps = {
  title: string
  direction: DiagramArgs["direction"]
  nodes: Node[]
  edges: Edge[]
  /** Draw the diagram in, rank by rank, instead of showing it at once. */
  reveal: boolean
  /** The box whose panel is open. */
  selected: string | null
  onSelectedChange: (id: string | null) => void
  /** What the panel beside a clicked box shows. */
  panel: (node: Node) => React.ReactNode
}

/** Time between ranks in the reveal, and the most the reveal may take. */
const RANK_STEP_MS = 90
const RANKS_MAX_MS = 540
/** How long an arrow takes to draw itself. */
const DRAW_MS = 320

function DiagramLayout({ title, direction, nodes, edges, reveal, selected, onSelectedChange, panel }: LayoutProps) {
  const nodeRefs = useRef(new Map<string, HTMLElement>())
  const labelRefs = useRef(new Map<number, HTMLElement>())
  const groupRefs = useRef(new Map<string, HTMLElement>())
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState<{
    nodes: Map<string, Size>
    labels: Map<number, Size>
    groups: Map<string, Size>
    /** Room the canvas has before it would scroll. */
    available: number
  } | null>(null)
  const groupNames = [...new Set(nodes.flatMap((n) => (n.group === null ? [] : [n.group])))]

  // Everything that changes a box's or label's rendered size.
  const contentKey = JSON.stringify([nodes.map((n) => [n.id, n.label]), edges.map((e) => e.label), groupNames])

  useLayoutEffect(() => {
    const measure = () => {
      const size = (el: HTMLElement | undefined) => ({ width: el?.offsetWidth ?? 0, height: el?.offsetHeight ?? 0 })
      const next = {
        nodes: new Map(nodes.map((n) => [n.id, size(nodeRefs.current.get(n.id))])),
        labels: new Map(edges.flatMap((e, i) => (e.label ? [[i, size(labelRefs.current.get(i))]] : []))),
        groups: new Map(groupNames.map((name) => [name, size(groupRefs.current.get(name))])),
        available: scrollerRef.current ? scrollerRef.current.clientWidth - paddingX(scrollerRef.current) : Infinity,
      }
      // Same sizes (e.g. the fonts were already loaded): keep the layout.
      const key = (v: typeof next) => JSON.stringify([[...v.nodes], [...v.labels], [...v.groups], v.available])
      setSizes((current) => (current && key(current) === key(next) ? current : next))
    }
    measure()
    // Webfonts can land after the first measure and change box sizes.
    let cancelled = false
    void document.fonts.ready.then(() => !cancelled && measure())
    return () => {
      cancelled = true
    }
  }, [contentKey]) // contentKey covers everything measured

  const layout = useMemo(() => {
    if (!sizes || nodes.some((n) => !sizes.nodes.has(n.id))) return null
    const layoutFor = (direction: DiagramArgs["direction"]) => ({
      direction,
      ...layoutDiagram({
        direction,
        nodes: nodes.map((n) => ({ id: n.id, group: n.group, size: sizes.nodes.get(n.id)! })),
        edges: edges.map((e, i) => ({ from: e.from, to: e.to, labelSize: sizes.labels.get(i) ?? null })),
        groupLabels: sizes.groups,
      }),
    })
    // A left-to-right diagram too wide for the card reads better turned
    // top-down than scrolled sideways.
    const preferred = layoutFor(direction)
    return direction === "right" && preferred.width > sizes.available ? layoutFor("down") : preferred
  }, [sizes])

  // Reveal order: boxes rank by rank along the flow, each arrow drawing
  // itself once its source box is in, and labels and arrowheads as it ends.
  const delays = useMemo(() => {
    if (!layout) return null
    const along = layout.direction === "down" ? "y" : "x"
    const size = along === "y" ? "height" : "width"
    const centre = (id: string) => {
      const r = layout.nodes.get(id)!
      return Math.round(r[along] + r[size] / 2)
    }
    const ranks = [...new Set(nodes.map((n) => centre(n.id)))].sort((a, b) => a - b)
    const step = Math.min(RANK_STEP_MS, RANKS_MAX_MS / Math.max(1, ranks.length - 1))
    const node = new Map(nodes.map((n) => [n.id, ranks.indexOf(centre(n.id)) * step]))
    const edge = edges.map((e) => node.get(e.from)! + 140)
    return {
      node,
      edge,
      edgeEnd: edge.map((d) => d + DRAW_MS - 60),
      group: new Map(groupNames.map((name) => [name, Math.max(0, Math.min(...nodes.filter((n) => n.group === name).map((n) => node.get(n.id)!)) - 40)])),
    }
  }, [layout])

  // The canvas starts at the streaming view's height and grows to the
  // diagram's, rather than jumping.
  const [grown, setGrown] = useState(!reveal)
  useEffect(() => {
    if (!layout || grown) return
    const frame = requestAnimationFrame(() => setGrown(true))
    return () => cancelAnimationFrame(frame)
  }, [layout, grown])
  const height = layout && grown ? layout.height : reveal ? GHOST_HEIGHT : undefined

  const delay = (ms: number | undefined) => (reveal && ms !== undefined ? ({ "--delay": `${Math.round(ms)}ms` } as CSSProperties) : {})
  const arrows = useMemo(
    () => layout?.edges.map((edge) => ({ d: roundedPath(edge.points), head: arrowHead(edge.points) })) ?? [],
    [layout]
  )

  return (
    <Card className={styles.card} role="region" aria-label={title}>
      <Head title={title} />

      <div ref={scrollerRef} className={styles.scroller}>
        <div
          className={styles.canvas}
          style={{ width: layout?.width, height }}
          data-ready={layout ? true : undefined}
          data-reveal={(reveal && layout) || undefined}
        >
          {reveal && <Ghost />}

          {layout?.groups.map((group) => (
            <div
              key={group.name}
              className={styles.group}
              style={{ ...rectStyle(group.rect), ...delay(delays?.group.get(group.name)) }}
            />
          ))}

          {layout && (
            <svg className={styles.edges} width={layout.width} height={layout.height} aria-hidden>
              {arrows.map(({ d, head }, i) => {
                const { from, to } = edges[i]!
                const active = (selected !== null && (from === selected || to === selected)) || undefined
                return (
                  <g key={i}>
                    <path d={d} pathLength={1} className={styles.edge} data-active={active} style={delay(delays?.edge[i])} />
                    <path d={head} className={styles.arrowHead} data-active={active} style={delay(delays?.edgeEnd[i])} />
                  </g>
                )
              })}
            </svg>
          )}

          {groupNames.map((name) => (
            <span
              key={name}
              ref={(el) => void (el ? groupRefs.current.set(name, el) : groupRefs.current.delete(name))}
              className={styles.groupName}
              style={{ ...placeAt(layout?.groups.find((g) => g.name === name)?.label), ...delay(delays?.group.get(name)) }}
            >
              {name}
            </span>
          ))}

          {edges.map((edge, i) =>
            edge.label ? (
              <span
                key={i}
                ref={(el) => void (el ? labelRefs.current.set(i, el) : labelRefs.current.delete(i))}
                className={styles.edgeLabel}
                style={{ ...placeAt(layout?.edges[i]?.label), ...delay(delays?.edgeEnd[i]) }}
              >
                {edge.label}
              </span>
            ) : null
          )}

          {nodes.map((node) => (
            // The panel renders in a portal beside its box, so the card's
            // sideways scrolling can't clip it. Base UI flips it to the other
            // side when there's no room, and closes it on Escape or a click
            // outside, returning focus to the box.
            <Popover
              key={node.id}
              open={selected === node.id}
              onOpenChange={(open) => onSelectedChange(open ? node.id : null)}
            >
              <PopoverTrigger
                ref={(el: HTMLButtonElement | null) => void (el ? nodeRefs.current.set(node.id, el) : nodeRefs.current.delete(node.id))}
                className={styles.node}
                style={{ ...placeAt(layout?.nodes.get(node.id)), ...delay(delays?.node.get(node.id)) }}
              >
                {node.label}
              </PopoverTrigger>
              <PopoverContent side="right" align="center" sideOffset={10} className={styles.panel}>
                {panel(node)}
              </PopoverContent>
            </Popover>
          ))}
        </div>
      </div>
    </Card>
  )
}

/** The selected box: its detail, and a field to ask for a change to it. */
function NodePanel({ node, onAsk }: { node: Node; onAsk?: (request: string) => void }) {
  const [request, setRequest] = useState("")
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (request.trim()) onAsk?.(request.trim())
  }

  return (
    <>
      <p className={styles.panelLabel}>{node.label}</p>
      {node.detail && <p className={styles.panelDetail}>{node.detail}</p>}
      {onAsk && (
        <form className={styles.ask} onSubmit={submit}>
          <Input
            size="sm"
            value={request}
            onChange={(event) => setRequest(event.target.value)}
            placeholder="Ask for a change…"
            aria-label={`Ask for a change to ${node.label}`}
          />
          <Button type="submit" size="sm" variant="secondary" disabled={!request.trim()}>
            Ask <ArrowRightIcon size={14} aria-hidden />
          </Button>
        </form>
      )}
    </>
  )
}

/**
 * Boxes and labels keep their natural size (it's what was measured, and
 * re-measuring must see it again); only their position comes from the
 * layout. Unplaced ones stay hidden.
 */
const placeAt = (p: Point | null | undefined): CSSProperties =>
  p ? { transform: `translate(${p.x}px, ${p.y}px)` } : { visibility: "hidden" }

/** Groups have no natural size: theirs comes from the layout. */
const rectStyle = (r: { x: number; y: number; width: number; height: number }): CSSProperties => ({
  transform: `translate(${r.x}px, ${r.y}px)`,
  width: r.width,
  height: r.height,
})

/** Straight runs joined by quarter-round corners (radius up to 8px). */
function roundedPath(points: Point[]) {
  const pts = distinct(points)
  if (pts.length === 0) return ""
  let d = `M${pts[0]!.x},${pts[0]!.y}`
  for (let i = 1; i < pts.length - 1; i++) {
    const [prev, p, next] = [pts[i - 1]!, pts[i]!, pts[i + 1]!]
    const into = Math.hypot(p.x - prev.x, p.y - prev.y)
    const out = Math.hypot(next.x - p.x, next.y - p.y)
    const r = Math.min(8, into / 2, out / 2)
    const before = { x: p.x - ((p.x - prev.x) / into) * r, y: p.y - ((p.y - prev.y) / into) * r }
    const after = { x: p.x + ((next.x - p.x) / out) * r, y: p.y + ((next.y - p.y) / out) * r }
    d += ` L${before.x},${before.y} Q${p.x},${p.y} ${after.x},${after.y}`
  }
  const last = pts.at(-1)!
  return pts.length > 1 ? `${d} L${last.x},${last.y}` : d
}

/**
 * A small triangle with its tip at the route's end, pointing along its last
 * run. Drawn separately from the line so it can appear once the line has
 * drawn itself in (an SVG marker would show from the start).
 */
function arrowHead(points: Point[]) {
  const pts = distinct(points)
  const [a, b] = [pts.at(-2), pts.at(-1)]
  if (!a || !b) return ""
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length]
  const back = { x: b.x - ux * 6.5, y: b.y - uy * 6.5 }
  const side = { x: -uy * 3.5, y: ux * 3.5 }
  return `M${b.x},${b.y} L${back.x + side.x},${back.y + side.y} L${back.x - side.x},${back.y - side.y} Z`
}

const distinct = (points: Point[]) =>
  points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1]!.x, p.y - points[i - 1]!.y) > 0.5)

const paddingX = (el: HTMLElement) => {
  const style = getComputedStyle(el)
  return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
}
