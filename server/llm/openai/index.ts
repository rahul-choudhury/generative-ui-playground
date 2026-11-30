/**
 * The OpenAI provider: calls the Responses API and yields our own
 * StreamEvents. The only place that knows OpenAI's event names.
 */
import type {
  ResponseInputItem,
  ResponseOutputItem,
  ResponseStreamEvent,
} from "openai/resources/responses/responses"
import type { Message, StreamEvent } from "../../../shared/protocol"
import type { PassOptions, Provider, Turn } from "../provider"
import { systemPrompt } from "../system-prompt"
import { client, configured, model as defaultModel, reasoningEffort } from "./client"
import { outputToInput, toOpenAIInput, toOpenAITool } from "./convert"
import { toUsage } from "./usage"

export const openai: Provider = {
  configured,
  defaultModel,
  startTurn(messages: Message[]): Turn {
    let input = toOpenAIInput(messages)
    let output: ResponseOutputItem[] = []
    return {
      async *pass(options) {
        const outcome = yield* streamPass(input, options)
        if (outcome.kind === "stopped") return "stopped"
        output = outcome.output
        return "completed"
      },
      // The response's output (including encrypted reasoning, which OpenAI
      // recommends passing back between tool turns), then an output for
      // every call.
      addToolOutputs(outputs) {
        input = [
          ...input,
          ...output.flatMap(outputToInput),
          ...outputs.map(
            ({ id, output }): ResponseInputItem => ({ type: "function_call_output", call_id: id, output })
          ),
        ]
      },
    }
  },
}

type PassOutcome = { kind: "stopped" } | { kind: "completed"; output: ResponseOutputItem[] }

/** One model request, streamed as our events. */
async function* streamPass(
  input: ResponseInputItem[],
  { model, tools, signal, onToolCall }: PassOptions
): AsyncGenerator<StreamEvent, PassOutcome> {
  const stream = await client().responses.create(
    {
      model,
      instructions: systemPrompt,
      input,
      tools: tools.map(toOpenAITool),
      tool_choice: tools.length > 0 ? "auto" : "none",
      include: ["reasoning.encrypted_content"],
      ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
      stream: true,
      store: false, // stateless: the client sends the full history each time
    },
    { signal }
  )

  // Argument deltas carry OpenAI's item_id, not the call_id we use as the
  // widget id, so remember the mapping from output_item.added.
  const callIdByItemId = new Map<string, string>()
  let output: ResponseOutputItem[] = []

  for await (const event of stream) {
    if (LOG_EVENTS) logEvent(event)

    switch (event.type) {
      case "response.output_text.delta":
      case "response.refusal.delta":
        yield { type: "text-delta", delta: event.delta }
        break

      // Function calls. A reasoning item may come first, so these are
      // tracked by id, never by output_index.
      case "response.output_item.added":
        if (event.item.type === "function_call") {
          if (event.item.id) callIdByItemId.set(event.item.id, event.item.call_id)
          yield { type: "tool-call-start", id: event.item.call_id, name: event.item.name }
        }
        break

      case "response.function_call_arguments.delta": {
        const id = callIdByItemId.get(event.item_id)
        if (id) yield { type: "tool-call-delta", id, delta: event.delta }
        break
      }

      case "response.output_item.done":
        if (event.item.type === "function_call") {
          const { call_id: id, name } = event.item
          const args = parseArgs(event.item.arguments)
          yield { type: "tool-call-end", id, args }
          onToolCall({ id, name, args })
        }
        break

      // Usage only arrives in these final events. A reply cut off by Stop
      // never gets one, so its cost stays unknown. Each pass reports its
      // own usage; the client adds them up.
      case "response.completed": {
        const usage = toUsage(event.response)
        if (usage) yield { type: "usage", usage }
        output = event.response.output
        break
      }

      case "response.failed": {
        const usage = toUsage(event.response)
        if (usage) yield { type: "usage", usage } // partial work is still billed
        yield {
          type: "error",
          message: event.response.error?.message ?? "The model failed to respond.",
        }
        return { kind: "stopped" }
      }

      case "response.incomplete": {
        const usage = toUsage(event.response)
        if (usage) yield { type: "usage", usage }
        yield {
          type: "error",
          message: `Response cut off (${event.response.incomplete_details?.reason ?? "unknown reason"}).`,
        }
        return { kind: "stopped" }
      }

      case "error":
        yield { type: "error", message: event.message }
        return { kind: "stopped" }

      // Everything else (created, in_progress, reasoning, item added/done…)
      // isn't needed.
    }
  }

  return { kind: "completed", output }
}

/**
 * Strict mode guarantees valid JSON in practice. If it ever isn't, pass null
 * and let the client's schema check reject it rather than crash the stream.
 */
function parseArgs(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    console.error("[llm] unparseable tool arguments:", json)
    return null
  }
}

// ─── Debug logging ──────────────────────────────────────────────────────────
// LOG_LLM_EVENTS=1 prints every raw OpenAI event, one per line. Events that
// carry the whole response object are summarised so the log stays readable.

const LOG_EVENTS = process.env.LOG_LLM_EVENTS === "1"

function logEvent(event: ResponseStreamEvent) {
  const { sequence_number, ...rest } = event
  if ("response" in event) {
    const output = event.response.output.map((o) => ("name" in o ? `${o.type}:${o.name}` : o.type))
    console.log(`[llm] ${event.type} status=${event.response.status} output=[${output.join(", ")}]`)
    return
  }
  console.log(`[llm] ${JSON.stringify(rest)}`)
}
