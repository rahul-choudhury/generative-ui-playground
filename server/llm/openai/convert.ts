/**
 * Our shapes → Responses API shapes. Deliberately free of the OpenAI client
 * so it can be unit-tested without an API key.
 */
import type {
  FunctionTool,
  ResponseInputItem,
  ResponseOutputItem,
} from "openai/resources/responses/responses"
import { z } from "zod"
import type { Message } from "../../../shared/protocol"
import type { WidgetDefinition } from "../../../widgets/define"
import { toHistory, type HistoryItem } from "../history"

/**
 * strict: true makes OpenAI guarantee the arguments match the schema's shape
 * (every field present, no extras). Zod's JSON Schema output already uses
 * required + additionalProperties: false, which strict mode needs.
 */
export function toOpenAITool(widget: WidgetDefinition): FunctionTool {
  return {
    type: "function",
    name: widget.name,
    description: widget.description,
    parameters: z.toJSONSchema(widget.schema),
    strict: true,
  }
}

/** Full history → input items, in order. */
export function toOpenAIInput(messages: Message[]): ResponseInputItem[] {
  return toHistory(messages).flatMap(toInputItems)
}

/**
 * A tool call becomes a function_call plus its function_call_output. We send
 * only call_id (never OpenAI's item ids) because with store: false those
 * items don't exist server-side.
 */
function toInputItems(item: HistoryItem): ResponseInputItem[] {
  switch (item.type) {
    case "message":
      return [{ role: item.role, content: item.text }]
    case "tool-call":
      return [
        { type: "function_call", call_id: item.id, name: item.name, arguments: JSON.stringify(item.args) },
        { type: "function_call_output", call_id: item.id, output: item.output },
      ]
  }
}

/**
 * A response output item as next-pass input. Function calls go back without
 * OpenAI's item ids, the same shape history uses. Reasoning goes back whole,
 * encrypted content included. Messages become plain assistant text.
 */
export function outputToInput(item: ResponseOutputItem): ResponseInputItem[] {
  switch (item.type) {
    case "reasoning":
      return [item]
    case "function_call":
      return [{ type: "function_call", call_id: item.call_id, name: item.name, arguments: item.arguments }]
    case "message": {
      const text = item.content.map((part) => (part.type === "output_text" ? part.text : "")).join("")
      return text ? [{ role: "assistant", content: text }] : []
    }
    default:
      return []
  }
}
