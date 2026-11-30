/** OpenAI's usage object → our Usage, priced from the table in models.ts. */
import type { Response, ResponseUsage } from "openai/resources/responses/responses"
import type { Usage } from "../../../shared/protocol"
import { priceUsage, type Tier } from "../models"

/** OpenAI's reported service_tier → our price table's tier. */
function toTier(serviceTier: Response["service_tier"]): Tier | null {
  switch (serviceTier) {
    case "default":
      return "standard"
    case "flex":
      return "flex"
    case "priority": // renamed to "fast" on 2026-07-30
    case "fast":
      return "fast"
    case "ultrafast":
      return "ultrafast"
    default:
      return null // scale, unknown → don't guess
  }
}

/**
 * Documented but not yet in the SDK types, and not returned by gpt-6-luna as
 * of 2026-11-06. When absent, every cache write is a default 30-minute one.
 */
type CacheWriteDetails = { ttl_30m_tokens?: number; ttl_12h_tokens?: number }

export function toUsage(response: Response): Usage | null {
  const usage: ResponseUsage | undefined = response.usage
  if (!usage) return null
  const details = (usage.input_tokens_details as { cache_write_tokens_details?: CacheWriteDetails })
    .cache_write_tokens_details
  return priceUsage(response.model, toTier(response.service_tier), {
    input: usage.input_tokens,
    cached: usage.input_tokens_details?.cached_tokens ?? 0,
    writes: usage.input_tokens_details?.cache_write_tokens ?? 0,
    writesExtended: details?.ttl_12h_tokens ?? 0,
    output: usage.output_tokens,
    reasoning: usage.output_tokens_details?.reasoning_tokens ?? 0,
  })
}
