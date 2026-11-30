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

export type Tier = "standard" | "flex" | "fast" | "ultrafast"

type ModelInfo = {
  provider: ProviderId
  /** Shown in the model selector. */
  label: string
  maxInputTokens: number
  /** Above this many input tokens, the ENTIRE request uses `long` rates. Null: no such step. */
  longContextThreshold: number | null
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
  // https://developers.openai.com/api/docs/models/gpt-6.1-terra, checked
  // 2026-11-06. ~10× Luna; note cached input is 95% off here, not 90%.
  "gpt-6.1-terra": {
    provider: "openai",
    label: "GPT-6.1 Terra",
    maxInputTokens: 922_000, // context window is 1,050,000 incl. 128,000 output
    longContextThreshold: 272_000,
    tiers: {
      standard: {
        short: { input: 1.0, cachedInput: 0.05, cacheWrite: 1.25, cacheWriteExtended: 2.5, output: 5.0 },
        long: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, cacheWriteExtended: 5.0, output: 7.5 },
      },
      flex: {
        short: { input: 0.5, cachedInput: 0.025, cacheWrite: 0.625, cacheWriteExtended: 1.25, output: 2.5 },
        long: { input: 1.0, cachedInput: 0.05, cacheWrite: 1.25, cacheWriteExtended: 2.5, output: 3.75 },
      },
      fast: {
        short: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, cacheWriteExtended: 5.0, output: 10.0 },
        long: { input: 4.0, cachedInput: 0.2, cacheWrite: 5.0, cacheWriteExtended: 10.0, output: 15.0 },
      },
    },
  },
  // https://developers.openai.com/api/docs/models/gpt-6.1-sol, checked
  // 2026-11-06. 2× Terra, 20× Luna; the only one offered on Ultrafast.
  "gpt-6.1-sol": {
    provider: "openai",
    label: "GPT-6.1 Sol",
    maxInputTokens: 922_000, // context window is 1,050,000 incl. 128,000 output
    longContextThreshold: 272_000,
    tiers: {
      standard: {
        short: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, cacheWriteExtended: 5.0, output: 10.0 },
        long: { input: 4.0, cachedInput: 0.2, cacheWrite: 5.0, cacheWriteExtended: 10.0, output: 15.0 },
      },
      flex: {
        short: { input: 1.0, cachedInput: 0.05, cacheWrite: 1.25, cacheWriteExtended: 2.5, output: 5.0 },
        long: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, cacheWriteExtended: 5.0, output: 7.5 },
      },
      fast: {
        short: { input: 4.0, cachedInput: 0.2, cacheWrite: 5.0, cacheWriteExtended: 10.0, output: 20.0 },
        long: { input: 8.0, cachedInput: 0.4, cacheWrite: 10.0, cacheWriteExtended: 20.0, output: 30.0 },
      },
      ultrafast: {
        short: { input: 12.0, cachedInput: 0.6, cacheWrite: 15.0, cacheWriteExtended: 30.0, output: 60.0 },
        long: { input: 24.0, cachedInput: 1.2, cacheWrite: 30.0, cacheWriteExtended: 60.0, output: 90.0 },
      },
    },
  },
  // Anthropic. Context windows are 1M tokens; maxInputTokens leaves room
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
  // No long-context step: the whole 1M window is billed at one rate.
  "claude-sonnet-5-5": {
    provider: "anthropic",
    label: "Claude Sonnet 5.5",
    maxInputTokens: 968_000,
    longContextThreshold: null,
    tiers: {
      standard: {
        short: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, cacheWriteExtended: 4.0, output: 10.0 },
        long: { input: 2.0, cachedInput: 0.1, cacheWrite: 2.5, cacheWriteExtended: 4.0, output: 10.0 },
      },
    },
  },
  "claude-opus-5-5": {
    provider: "anthropic",
    label: "Claude Opus 5.5",
    maxInputTokens: 968_000,
    longContextThreshold: null,
    tiers: {
      standard: {
        short: { input: 4.0, cachedInput: 0.2, cacheWrite: 5.0, cacheWriteExtended: 8.0, output: 20.0 },
        long: { input: 4.0, cachedInput: 0.2, cacheWrite: 5.0, cacheWriteExtended: 8.0, output: 20.0 },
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
    const long = model.longContextThreshold !== null && input > model.longContextThreshold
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
