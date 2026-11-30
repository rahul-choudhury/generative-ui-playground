import Anthropic from "@anthropic-ai/sdk"

/** Without ANTHROPIC_API_KEY, Anthropic's models aren't offered. */
export const configured = Boolean(process.env.ANTHROPIC_API_KEY)

// Created on first use, like the OpenAI client.
let instance: Anthropic | undefined
export const client = () => (instance ??= new Anthropic())

export const model = process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5"

/**
 * Required by the API. Replies here are short; this only stops a runaway.
 * models.ts subtracts it from the 1M context window for maxInputTokens.
 */
export const MAX_OUTPUT_TOKENS = 32_000
