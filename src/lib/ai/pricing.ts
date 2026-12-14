/**
 * Estimated USD per 1M tokens [input, output]. Estimates only: shown as "est." in the UI.
 * shortcut: static table matched by model-name prefix; update when providers change prices.
 */
const PRICES: Array<[RegExp, number, number]> = [
  [/^gpt-4o-mini/, 0.15, 0.6],
  [/^gpt-4\.1-mini/, 0.4, 1.6],
  [/^gpt-4\.1-nano/, 0.1, 0.4],
  [/^gpt-4\.1/, 2, 8],
  [/^gpt-4o/, 2.5, 10],
  [/^gpt-5-mini/, 0.25, 2],
  [/^gpt-5-nano/, 0.05, 0.4],
  [/^gpt-5/, 1.25, 10],
  [/^claude-haiku/, 1, 5],
  [/^claude-sonnet/, 3, 15],
  [/^claude-opus/, 5, 25],
  [/^gemini-.*flash-lite/, 0.1, 0.4],
  [/^gemini-.*flash/, 0.3, 2.5],
  [/^gemini-.*pro/, 1.25, 10],
];

export function estimateCost(kind: string, model: string, input: number | null, output: number | null): number | null {
  if (kind === "ollama" || kind === "mock" || kind === "openai_compatible") return null;
  const p = PRICES.find(([re]) => re.test(model));
  if (!p || input == null || output == null) return null;
  return (input * p[1] + output * p[2]) / 1_000_000;
}
