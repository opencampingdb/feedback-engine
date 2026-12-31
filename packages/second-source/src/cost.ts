import type Anthropic from "@anthropic-ai/sdk";

/** The model the check asks, on Anthropic's API. PRICES are this model's. */
export const MODEL = "claude-haiku-5-5";

/**
 * Claude Haiku 5.5's prices in billionths of a US dollar per token, from
 * https://platform.claude.com/docs/en/about-claude/pricing, and web search at
 * US$10 per 1,000 searches. A prompt over 100,000 tokens costs five times as
 * much. The check writes no cache, so any cached tokens are priced as input
 * and any written as 1 hour writes, the dearer kind.
 */
export const PRICES = {
  longPromptOver: 100_000,
  standard: { input: 100, cacheWrite: 200, output: 500 },
  long: { input: 500, cacheWrite: 1000, output: 2500 },
  usOnly: 1.1,
  search: 10_000_000,
} as const;

export type UsageBlock = Pick<Anthropic.Usage, "input_tokens" | "output_tokens"> &
  Partial<Pick<Anthropic.Usage, "cache_creation_input_tokens" | "cache_read_input_tokens" | "server_tool_use" | "inference_geo">>;

/** What one answer cost, in billionths of a US dollar, rounded up. */
export function costOf(usage: UsageBlock): number {
  const read = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  const p = usage.input_tokens + read + written > PRICES.longPromptOver ? PRICES.long : PRICES.standard;
  const tokens = (usage.input_tokens + read) * p.input + written * p.cacheWrite + usage.output_tokens * p.output;
  const searches = (usage.server_tool_use?.web_search_requests ?? 0) * PRICES.search;
  return Math.ceil(usage.inference_geo === "us" ? tokens * PRICES.usOnly : tokens) + searches;
}

/** The calendar month (UTC) spending counts against: `YYYY-MM`. */
export const monthOf = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 7);
