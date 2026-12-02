/**
 * Our shapes → Messages API shapes. Deliberately free of the Anthropic
 * client so it can be unit-tested without an API key.
 */
import type {
  ContentBlock,
  ContentBlockParam,
  MessageParam,
  Tool,
} from "@anthropic-ai/sdk/resources/messages"
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema"
import { z } from "zod"
import type { Message } from "../../../shared/protocol"
import type { WidgetDefinition } from "../../../widgets/define"
import { toHistory } from "../history"

/**
 * strict: true constrains the arguments to the schema, like OpenAI's strict
 * mode. Anthropic's supports less of JSON Schema (no minLength, minimum,
 * maxItems, pattern…), so the SDK's transform moves those into the field's
 * description; Zod still enforces them on every call.
 *
 * Strict schemas share one grammar per request, with combined limits (16
 * nullable fields, plus an unpublished size cap): see "Schema complexity
 * limits" in Anthropic's structured outputs docs. Widgets with
 * `strict: false` are sent unconstrained to stay under them.
 */
export function toAnthropicTool(widget: WidgetDefinition): Tool {
  return {
    name: widget.name,
    description: widget.description,
    input_schema: transformJSONSchema(z.toJSONSchema(widget.schema)) as Tool["input_schema"],
    strict: widget.strict ?? true,
  }
}

/**
 * Full history → messages. The API wants alternating roles and each
 * tool_result in the user message straight after its tool_use, so
 * consecutive same-role items share a message, and calls made together
 * (an assistant message of tool_uses followed by one of results) stay
 * together.
 */
export function toAnthropicMessages(messages: Message[]): MessageParam[] {
  const result: { role: "user" | "assistant"; content: ContentBlockParam[] }[] = []
  const append = (role: "user" | "assistant", block: ContentBlockParam) => {
    const last = result.at(-1)
    if (last?.role === role) last.content.push(block)
    else result.push({ role, content: [block] })
  }

  for (const item of toHistory(messages)) {
    if (item.type === "message") {
      // The API rejects blank text blocks.
      if (item.text.trim()) append(item.role, { type: "text", text: item.text })
      continue
    }
    const use: ContentBlockParam = { type: "tool_use", id: item.id, name: item.name, input: toInput(item.args) }
    const output: ContentBlockParam = { type: "tool_result", tool_use_id: item.id, content: item.output }
    const [previous, last] = [result.at(-2), result.at(-1)]
    if (previous?.role === "assistant" && last?.content.every((block) => block.type === "tool_result")) {
      previous.content.push(use)
      last.content.push(output)
    } else {
      append("assistant", use)
      append("user", output)
    }
  }
  return result
}

/** tool_use input must be an object; unparseable arguments arrive as null. */
function toInput(args: unknown): Record<string, unknown> {
  return args !== null && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
}

/**
 * A response's content as next-pass input. Thinking goes back unmodified,
 * signature included, which the API requires during tool use.
 */
export function contentToInput(block: ContentBlock): ContentBlockParam[] {
  switch (block.type) {
    case "text":
      return block.text.trim() ? [{ type: "text", text: block.text }] : []
    case "thinking":
      return [{ type: "thinking", thinking: block.thinking, signature: block.signature }]
    case "redacted_thinking":
      return [{ type: "redacted_thinking", data: block.data }]
    case "tool_use":
      return [{ type: "tool_use", id: block.id, name: block.name, input: toInput(block.input) }]
    default:
      return []
  }
}
