import type { ModelOption, Usage } from "../../shared/protocol"

/**
 * Hand-maintained model limits and prices. Neither provider's API exposes
 * them, so these must be updated when the providers change them.
 *
 * OpenAI: https://developers.openai.com/api/docs/pricing
 *   Last checked: 2026-11-06, confirmed against live usage objects.
 * Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
 *   Last checked: 2026-11-30.
 */

export type ProviderId = "openai" | "anthropic"

/** USD per 1M tokens. */
type Rates = {
  input: number
  cachedInput: number
  /** The default cache lifetime: 30 minutes on OpenAI, 5 on Anthropic. */
  cacheWrite: number
  /** Opt-in longer lifetime: 12 hours on OpenAI, 1 on Anthropic. Unused here. */
  cacheWriteExtended: number
  output: number // reasoning tokens are billed as output
}

export type Tier = "standard" | "flex" | "fast"

type ModelInfo = {
  provider: ProviderId
  /** Shown in the model selector. */
  label: string
  maxInputTokens: number
  /** Above this many input tokens, the ENTIRE request uses `long` rates. */
  longContextThreshold: number
  tiers: Partial<Record<Tier, { short: Rates; long: Rates }>>
}

const MODELS: Record<string, ModelInfo> = {
  "gpt-6-luna": {
    provider: "openai",
    label: "GPT-6 Luna",
    maxInputTokens: 922_000, // context window is 1,050,000 incl. 128,000 output
    longContextThreshold: 272_000,
    tiers: {
      standard: {
        short: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, cacheWriteExtended: 0.25, output: 0.5 },
        long: { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, cacheWriteExtended: 0.5, output: 0.75 },
      },
      flex: {
        short: { input: 0.05, cachedInput: 0.005, cacheWrite: 0.0625, cacheWriteExtended: 0.125, output: 0.25 },
        long: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, cacheWriteExtended: 0.25, output: 0.375 },
      },
      fast: {
        short: { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, cacheWriteExtended: 0.5, output: 1.0 },
        long: { input: 0.4, cachedInput: 0.04, cacheWrite: 0.5, cacheWriteExtended: 1.0, output: 1.5 },
      },
    },
  },
  // Anthropic. The context window is 1M tokens; maxInputTokens leaves room
  // for the max_tokens the provider asks for (32,000).
  "claude-haiku-5-5": {
    provider: "anthropic",
    label: "Claude Haiku 5.5",
    maxInputTokens: 968_000,
    longContextThreshold: 100_000, // counts cache reads and writes too
    tiers: {
      standard: {
        short: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, cacheWriteExtended: 0.2, output: 0.5 },
        long: { input: 0.5, cachedInput: 0.05, cacheWrite: 0.625, cacheWriteExtended: 1.0, output: 2.5 },
      },
    },
  },
}

/** Exact match first, then a dated snapshot like "gpt-6-luna-2026-09-22". */
function findModel(name: string): ModelInfo | undefined {
  return (
    MODELS[name] ??
    Object.entries(MODELS).find(([id]) => name.startsWith(`${id}-`))?.[1]
  )
}

/**
 * Token counts from one response, normalised by the provider: cached,
 * writes and writesExtended are subsets of input, reasoning of output.
 */
export type TokenCounts = {
  input: number
  cached: number
  writes: number
  writesExtended: number
  output: number
  reasoning: number
}

/** A response's usage, priced. Cost is null for unknown models or tiers. */
export function priceUsage(modelName: string, tier: Tier | null, tokens: TokenCounts): Usage {
  const { input, cached, writes, writesExtended, output, reasoning } = tokens
  const model = findModel(modelName)
  const prices = model && tier ? model.tiers[tier] : undefined

  let costUsd: number | null = null
  if (model && prices) {
    // Over the threshold, the whole request is billed at long-context rates.
    const long = input > model.longContextThreshold
    const rates = long ? prices.long : prices.short
    // cached and writes are subsets of input; don't double-count them.
    const plainInput = input - cached - writes

    costUsd =
      (plainInput * rates.input +
        cached * rates.cachedInput +
        (writes - writesExtended) * rates.cacheWrite +
        writesExtended * rates.cacheWriteExtended +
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
    model: modelName,
    maxInputTokens: model?.maxInputTokens ?? null,
    longContextThreshold: model?.longContextThreshold ?? null,
  }
}

/**
 * Every priced model, so every reply's cost can be shown. provider.ts
 * narrows this to providers with an API key; the server rejects the rest.
 */
export function listModels(): ModelOption[] {
  return Object.entries(MODELS).map(([id, info]) => {
    const standard = info.tiers.standard?.short
    return {
      id,
      label: info.label,
      inputPerMillion: standard?.input ?? null,
      outputPerMillion: standard?.output ?? null,
    }
  })
}

/** Which provider serves a model from the table; undefined for any other name. */
export const modelProvider = (id: string): ProviderId | undefined =>
  Object.hasOwn(MODELS, id) ? MODELS[id]!.provider : undefined
