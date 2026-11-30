/** OpenAI's usage object → our Usage, priced from the table in models.ts. */
import type { Response, ResponseUsage } from "openai/resources/responses/responses"
import type { Usage } from "../../../shared/protocol"
import { findModel, type Tier } from "../models"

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

  const input = usage.input_tokens
  const cached = usage.input_tokens_details?.cached_tokens ?? 0
  const writes = usage.input_tokens_details?.cache_write_tokens ?? 0
  const output = usage.output_tokens
  const reasoning = usage.output_tokens_details?.reasoning_tokens ?? 0

  const model = findModel(response.model)
  const tier = toTier(response.service_tier)
  const prices = model && tier ? model.tiers[tier] : undefined

  let costUsd: number | null = null
  if (model && prices) {
    // Over the threshold, the whole request is billed at long-context rates.
    const rates = input > model.longContextThreshold ? prices.long : prices.short
    const details = (usage.input_tokens_details as { cache_write_tokens_details?: CacheWriteDetails })
      .cache_write_tokens_details
    const writes12h = details?.ttl_12h_tokens ?? 0
    const writes30m = writes - writes12h
    // cached and writes are subsets of input; don't double-count them.
    const plainInput = input - cached - writes

    costUsd =
      (plainInput * rates.input +
        cached * rates.cachedInput +
        writes30m * rates.cacheWrite30m +
        writes12h * rates.cacheWrite12h +
        output * rates.output) /
      1_000_000
  }

  return {
    inputTokens: input,
    cachedInputTokens: cached,
    cacheWriteTokens: writes,
    outputTokens: output,
    reasoningTokens: reasoning,
    costUsd,
    serviceTier: tier,
    model: response.model,
    maxInputTokens: model?.maxInputTokens ?? null,
    longContextThreshold: model?.longContextThreshold ?? null,
  }
}

