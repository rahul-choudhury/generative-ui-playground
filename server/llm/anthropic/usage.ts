/** Anthropic's usage object → our Usage, priced from the table in models.ts. */
import type { Message } from "@anthropic-ai/sdk/resources/messages"
import type { Usage } from "../../../shared/protocol"
import { priceUsage } from "../models"

export function toUsage(message: Pick<Message, "model" | "usage">): Usage {
  const usage = message.usage
  const cached = usage.cache_read_input_tokens ?? 0
  const writes = usage.cache_creation_input_tokens ?? 0
  // Only standard speed on the standard tier is priced here (we never ask
  // for fast mode; priority-tier prices are per contract).
  const standard = usage.service_tier === "standard" && usage.speed !== "fast"
  return priceUsage(message.model, standard ? "standard" : null, {
    // Unlike OpenAI's, Anthropic's input_tokens excludes cache reads and
    // writes; ours includes them.
    input: usage.input_tokens + cached + writes,
    cached,
    writes,
    writesExtended: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    output: usage.output_tokens,
    reasoning: usage.output_tokens_details?.thinking_tokens ?? 0,
  })
}
