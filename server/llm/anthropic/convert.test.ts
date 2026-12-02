import { describe, expect, test } from "bun:test"
import type { Message, Part } from "../../../shared/protocol"
import { definitions } from "../../../widgets/definitions"
import { toAnthropicMessages, toAnthropicTool } from "./convert"
import { toUsage } from "./usage"

const user = (...parts: Part[]): Message => ({ id: crypto.randomUUID(), role: "user", parts })
const assistant = (...parts: Part[]): Message => ({ id: crypto.randomUUID(), role: "assistant", parts })
const text = (text: string): Part => ({ type: "text", text })
const checklist = (id: string): Part => ({
  type: "widget",
  id,
  name: "show_checklist",
  args: { title: "Packing", items: [{ label: "Passport", checked: false }] },
})
const use = (id: string) => expect.objectContaining({ type: "tool_use", id })
const result = (id: string) => expect.objectContaining({ type: "tool_result", tool_use_id: id })

describe("toAnthropicMessages", () => {
  test("each tool_result follows its tool_use, and text after a widget gets its own turn", () => {
    expect(
      toAnthropicMessages([
        user(text("pack list")),
        assistant(text("Here:"), checklist("a"), text("Anything else?")),
        user(text("no")),
      ])
    ).toEqual([
      { role: "user", content: [{ type: "text", text: "pack list" }] },
      { role: "assistant", content: [{ type: "text", text: "Here:" }, use("a")] },
      { role: "user", content: [result("a")] },
      { role: "assistant", content: [{ type: "text", text: "Anything else?" }] },
      { role: "user", content: [{ type: "text", text: "no" }] },
    ])
  })

  test("calls made together stay together, and the next user turn joins their results", () => {
    const messages = toAnthropicMessages([
      user(text("two lists")),
      assistant(checklist("a"), checklist("b")),
      user({ type: "widget-state", widgetId: "a", state: [true] }, text("thanks")),
    ])
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"])
    expect(messages[1]!.content).toEqual([use("a"), use("b")])
    // Results first (the API requires it), then the widget_events note and the text.
    const content = messages[2]!.content as { type: string; text?: string }[]
    expect(content.map((b) => b.type)).toEqual(["tool_result", "tool_result", "text", "text"])
    expect(content[2]!.text).toStartWith("<widget_events>")
    expect(content[3]!.text).toBe("thanks")
  })

  test("blank text and unparseable arguments can't produce a request the API rejects", () => {
    const messages = toAnthropicMessages([
      user(text("go")),
      assistant(text("\n"), { type: "widget", id: "x", name: "show_checklist", args: null }),
      user(text("?")),
    ])
    expect(messages[1]!.content).toEqual([{ type: "tool_use", id: "x", name: "show_checklist", input: {} }])
  })
})

describe("toUsage", () => {
  const usage = (fields: Record<string, unknown>) =>
    toUsage({
      model: "claude-haiku-5-5",
      usage: {
        cache_creation: null,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        inference_geo: null,
        input_tokens: 0,
        output_tokens: 0,
        output_tokens_details: null,
        server_tool_use: null,
        service_tier: "standard",
        speed: "standard",
        ...fields,
      },
    })

  test("cache reads and writes count as input, priced at their own rates", () => {
    const result = usage({ input_tokens: 1_000, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 2_000, output_tokens: 500 })
    expect(result.inputTokens).toBe(43_000)
    expect(result.cachedInputTokens).toBe(40_000)
    // 1,000 × $0.10 + 40,000 × $0.01 + 2,000 × $0.125 + 500 × $0.50, per 1M
    expect(result.costUsd).toBeCloseTo(0.001, 10)
  })

  test("Haiku's long-context rates start above 100K input, cache reads included", () => {
    const result = usage({ input_tokens: 1_000, cache_read_input_tokens: 100_000 })
    // 1,000 × $0.50 + 100,000 × $0.05, per 1M: the whole request at long rates.
    expect(result.costUsd).toBeCloseTo(0.0055, 10)
  })

  test("fast mode isn't priced here, so its cost is unknown rather than wrong", () => {
    expect(usage({ input_tokens: 10, speed: "fast" }).costUsd).toBeNull()
  })
})

describe("toAnthropicTool", () => {
  // Anthropic's published limits across all strict schemas in one request
  // ("Schema complexity limits" in its structured outputs docs). Over them,
  // every request fails with a 400. There's also an unpublished size cap
  // that only the evals catch; a widget that trips it sets strict: false.
  test("the strict tools stay within Anthropic's combined schema limits", () => {
    const strict = definitions.map(toAnthropicTool).filter((tool) => tool.strict)
    let unions = 0
    let optional = 0
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== "object") return
      const schema = node as { type?: unknown; anyOf?: unknown; properties?: object; required?: string[] }
      if (Array.isArray(schema.type) || schema.anyOf) unions++
      if (schema.properties) optional += Object.keys(schema.properties).filter((k) => !schema.required?.includes(k)).length
      Object.values(node).forEach(walk)
    }
    strict.forEach((tool) => walk(tool.input_schema))

    expect(strict.length).toBeLessThanOrEqual(20)
    expect(optional).toBeLessThanOrEqual(24)
    expect(unions).toBeLessThanOrEqual(16)
  })
})
