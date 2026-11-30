/**
 * The Anthropic provider: calls the Messages API and yields our own
 * StreamEvents. The only place that knows Anthropic's event names.
 */
import type { ContentBlock, MessageParam, RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages"
import type { Message, StreamEvent } from "../../../shared/protocol"
import type { PassOptions, Provider, Turn } from "../provider"
import { systemPrompt } from "../system-prompt"
import { client, configured, MAX_OUTPUT_TOKENS, model as defaultModel } from "./client"
import { contentToInput, toAnthropicMessages, toAnthropicTool } from "./convert"
import { toUsage } from "./usage"

export const anthropic: Provider = {
  configured,
  defaultModel,
  startTurn(messages: Message[]): Turn {
    let input = toAnthropicMessages(messages)
    let content: ContentBlock[] = []
    return {
      async *pass(options) {
        const outcome = yield* streamPass(input, options)
        if (outcome.kind === "stopped") return "stopped"
        content = outcome.content
        return "completed"
      },
      // The response's content (including thinking, which must go back
      // with its tool calls), then a result for every call.
      addToolOutputs(outputs) {
        input = [
          ...input,
          { role: "assistant", content: content.flatMap(contentToInput) },
          {
            role: "user",
            content: outputs.map(({ id, output }) => ({ type: "tool_result", tool_use_id: id, content: output })),
          },
        ]
      },
    }
  },
}

type PassOutcome = { kind: "stopped" } | { kind: "completed"; content: ContentBlock[] }

/** One model request, streamed as our events. */
async function* streamPass(
  messages: MessageParam[],
  { model, tools, signal, onToolCall }: PassOptions
): AsyncGenerator<StreamEvent, PassOutcome> {
  const stream = client().messages.stream(
    {
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: systemPrompt,
      messages,
      // History only grows at the end, so caching up to the last block
      // (moved forward automatically each request) keeps hitting.
      cache_control: { type: "ephemeral" },
      ...(tools.length > 0 ? { tools: tools.map(toAnthropicTool) } : {}),
      // Thinking is on by default and returned encrypted (display "omitted"),
      // like OpenAI's reasoning, so nothing is set for it.
    },
    { signal }
  )

  // Argument deltas carry the block's index, so remember which call each
  // tool_use block is, and collect its JSON until the block stops.
  const calls = new Map<number, { id: string; name: string; json: string }>()

  for await (const event of stream) {
    if (LOG_EVENTS) logEvent(event)

    switch (event.type) {
      case "content_block_start":
        if (event.content_block.type === "tool_use") {
          const { id, name } = event.content_block
          calls.set(event.index, { id, name, json: "" })
          yield { type: "tool-call-start", id, name }
        }
        break

      case "content_block_delta":
        if (event.delta.type === "text_delta") {
          yield { type: "text-delta", delta: event.delta.text }
        } else if (event.delta.type === "input_json_delta") {
          const call = calls.get(event.index)
          if (call) {
            call.json += event.delta.partial_json
            yield { type: "tool-call-delta", id: call.id, delta: event.delta.partial_json }
          }
        }
        break

      case "content_block_stop": {
        const call = calls.get(event.index)
        if (call) {
          const args = parseArgs(call.json)
          yield { type: "tool-call-end", id: call.id, args }
          onToolCall({ id: call.id, name: call.name, args })
        }
        break
      }

      // Everything else (message_start, thinking and signature deltas,
      // message_delta, message_stop) isn't needed: the final message below
      // has the usage and stop reason.
    }
  }

  // Usage arrives with the final message. A reply cut off by Stop never
  // gets here, so its cost stays unknown, as with OpenAI.
  const message = await stream.finalMessage()
  yield { type: "usage", usage: toUsage(message) }

  switch (message.stop_reason) {
    case "max_tokens":
    case "model_context_window_exceeded":
      yield { type: "error", message: `Response cut off (${message.stop_reason}).` }
      return { kind: "stopped" }
    case "refusal":
      yield { type: "error", message: "The model declined to respond." }
      return { kind: "stopped" }
  }
  return { kind: "completed", content: message.content }
}

/**
 * Strict mode guarantees valid JSON in practice. A call with no arguments
 * streams no deltas at all, so "" is an empty object. If the JSON is ever
 * invalid, pass null and let the client's schema check reject it.
 */
function parseArgs(json: string): unknown {
  if (json === "") return {}
  try {
    return JSON.parse(json)
  } catch {
    console.error("[llm] unparseable tool arguments:", json)
    return null
  }
}

// ─── Debug logging ──────────────────────────────────────────────────────────
// LOG_LLM_EVENTS=1 prints every raw Anthropic event, one per line.

const LOG_EVENTS = process.env.LOG_LLM_EVENTS === "1"

function logEvent(event: RawMessageStreamEvent) {
  console.log(`[llm] ${JSON.stringify(event)}`)
}
