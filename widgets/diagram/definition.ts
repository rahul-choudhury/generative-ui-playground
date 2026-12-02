/**
 * The diagram widget's contract with the model: a graph of boxes and arrows.
 * The model says what connects to what; the layout is computed in code
 * (component.tsx), because models place boxes badly.
 */
import { z } from "zod"
import { defineWidget, text } from "../define"

export const diagramSchema = z
  .object({
    title: text().describe("Short heading, e.g. 'How a request reaches the database', 'Checkout flow'."),
    direction: z
      .enum(["down", "right"])
      .describe("'down' for flows and hierarchies read top to bottom; 'right' for pipelines read left to right."),
    nodes: z
      .array(
        z.object({
          id: text().describe("Short unique id used by edges, e.g. 'api', 'db', 'check_stock'."),
          label: text().describe("What the box says, 1–5 words, e.g. 'API gateway'."),
          detail: text()
            .nullable()
            .describe("One sentence the user sees when they click the box, or null."),
          group: text()
            .nullable()
            .describe(
              "Name of a box drawn around related nodes, e.g. 'Backend', 'AWS'. Nodes with the same group are drawn together. Null if none."
            ),
        })
      )
      .min(2)
      .max(24)
      .describe("The boxes, 2–24 of them, in reading order."),
    edges: z
      .array(
        z.object({
          from: text().describe("id of the node the arrow starts at."),
          to: text().describe("id of the node the arrow points to."),
          label: text().nullable().describe("1–3 words on the arrow, e.g. 'HTTPS', 'if valid', 'writes', or null."),
        })
      )
      .max(40)
      .describe("Arrows between nodes, by id."),
  })
  // Strict mode can't express "ids are unique" or "edges point at real
  // nodes", so this is checked here; a broken graph goes to the
  // invalid-data fallback rather than rendering dangling arrows.
  .superRefine((value, ctx) => {
    const ids = new Set<string>()
    value.nodes.forEach((node, i) => {
      if (ids.has(node.id)) ctx.addIssue({ code: "custom", path: ["nodes", i, "id"], message: `duplicate id "${node.id}"` })
      ids.add(node.id)
    })
    value.edges.forEach((edge, i) => {
      for (const end of ["from", "to"] as const) {
        if (!ids.has(edge[end])) {
          ctx.addIssue({ code: "custom", path: ["edges", i, end], message: `no node with id "${edge[end]}"` })
        }
      }
    })
  })

export type DiagramArgs = z.infer<typeof diagramSchema>

export const diagram = defineWidget({
  name: "show_diagram",
  label: "diagram",
  description: [
    "Draw a diagram of boxes and arrows: how parts of a system connect ('architecture of a URL shortener',",
    "'how OAuth works between app, browser and server'), a flowchart with decisions or loops ('refund approval flow'),",
    "or a structure ('org chart of a startup'). Use when the user asks to draw, diagram, sketch or map something,",
    "or when the answer is mainly about how several parts connect or branch.",
    "Not for a straight sequence of steps, an itinerary or a history: those are a timeline (show_steps).",
    "Not for tasks to tick off, comparisons, or a single fact.",
    "To change a diagram already shown, call this tool again with the whole updated diagram.",
  ].join(" "),
  schema: diagramSchema,
  // Too big for Anthropic's strict-schema budget alongside the other
  // widgets (every request failed). The superRefine above still applies.
  strict: false,
})
