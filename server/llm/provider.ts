/**
 * The seam between the chat loop (stream.ts) and a model provider. The loop
 * owns what's provider-neutral: which widgets are offered, fetching data,
 * deciding on a second pass and what each call's output says. A provider
 * owns its SDK: request and event formats, tool definitions, usage.
 */
import type { Message, StreamEvent } from "../../shared/protocol"
import type { WidgetDefinition } from "../../widgets/define"
import { openai } from "./openai"

/** A widget call whose arguments have finished streaming. */
export type ToolCall = { id: string; name: string; args: unknown }

export type PassOptions = {
  /** Already validated against the price table. */
  model: string
  /** The widgets the model may call in this pass; may be empty. */
  tools: WidgetDefinition[]
  signal: AbortSignal
  /** Called for each call, in order, right after its tool-call-end event. */
  onToolCall: (call: ToolCall) => void
}

export interface Provider {
  /** The model used when the client doesn't pick one. */
  defaultModel: string
  /** One reply to the conversation so far (see history.ts for the shared walk). */
  startTurn(messages: Message[]): Turn
}

export interface Turn {
  /**
   * One model request, streamed as our events (usage included). Returns
   * "stopped" when it ended in a provider error, already yielded as an error
   * event. Thrown errors are reported by the caller.
   */
  pass(options: PassOptions): AsyncGenerator<StreamEvent, "completed" | "stopped">
  /**
   * Prepare the next pass: the last pass's output, then these outputs, one
   * per call it made, in the same order.
   */
  addToolOutputs(outputs: { id: string; output: string }[]): void
}

export const provider: Provider = openai
