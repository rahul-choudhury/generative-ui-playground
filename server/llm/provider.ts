/**
 * The seam between the chat loop (stream.ts) and a model provider. The loop
 * owns what's provider-neutral: which widgets are offered, fetching data,
 * deciding on a second pass and what each call's output says. A provider
 * owns its SDK: request and event formats, tool definitions, usage.
 */
import type { Message, ModelOption, StreamEvent } from "../../shared/protocol"
import type { WidgetDefinition } from "../../widgets/define"
import { anthropic } from "./anthropic"
import { listModels, modelProvider, type ProviderId } from "./models"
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
  /** Whether its API key is set. Unconfigured providers' models aren't offered. */
  configured: boolean
  /** Its model when the client doesn't pick one (from e.g. OPENAI_MODEL). */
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

/** In order of preference for the server's default model. */
const providers: Record<ProviderId, Provider> = { openai, anthropic }

/** What the model selector offers: priced models from configured providers. */
export const selectableModels: ModelOption[] = listModels().filter(
  (option) => providers[modelProvider(option.id)!].configured
)

export const isSelectableModel = (id: string) => selectableModels.some((option) => option.id === id)

/** The first configured provider's default; undefined when no key is set. */
export const defaultModel: string | undefined = Object.values(providers).find((p) => p.configured)?.defaultModel

/** The provider that serves a model from the price table. */
export function providerFor(model: string): Provider {
  const id = modelProvider(model)
  if (!id) throw new Error(`No provider for model "${model}"; it isn't in server/llm/models.ts.`)
  return providers[id]
}

/**
 * Each configured provider's default model must be in the price table and
 * belong to that provider: the browser falls back to the server's default
 * and sends it with every message, so a bad one would fail every request.
 * Returns what's wrong, for the server to refuse to start with.
 */
export function configurationProblems(): string[] {
  if (defaultModel === undefined) return ["No provider is configured: set OPENAI_API_KEY or ANTHROPIC_API_KEY."]
  return Object.entries(providers).flatMap(([id, provider]) =>
    provider.configured && modelProvider(provider.defaultModel) !== id
      ? [
          `The default ${id} model "${provider.defaultModel}" has no ${id} prices in server/llm/models.ts. ` +
            `Add them, or pick one of: ${selectableModels.map((m) => m.id).join(", ")}.`,
        ]
      : []
  )
}
