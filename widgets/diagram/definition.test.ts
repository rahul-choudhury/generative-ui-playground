import { describe, expect, test } from "bun:test"
import { validateWidget } from "../validate"

const node = (id: string) => ({ id, label: id.toUpperCase(), detail: null, group: null })
const graph = {
  title: "Request path",
  direction: "down",
  nodes: [node("web"), node("api"), node("db")],
  edges: [
    { from: "web", to: "api", label: "HTTPS" },
    { from: "api", to: "db", label: null },
  ],
}

describe("diagram validation (beyond what strict mode enforces)", () => {
  test("a well-formed graph is valid", () => {
    expect(validateWidget("show_diagram", graph).status).toBe("ok")
  })

  test("an edge to a missing node is rejected, naming the end and id", () => {
    const result = validateWidget("show_diagram", { ...graph, edges: [...graph.edges, { from: "api", to: "cache", label: null }] })
    expect(result).toEqual({ status: "invalid", issues: ['edges.2.to: no node with id "cache"'] })
  })

  test("a repeated id is rejected at its second use", () => {
    const result = validateWidget("show_diagram", { ...graph, nodes: [...graph.nodes, node("api")] })
    expect(result).toEqual({ status: "invalid", issues: ['nodes.3.id: duplicate id "api"'] })
  })
})
