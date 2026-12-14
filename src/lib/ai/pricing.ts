/**
 * Estimated USD per 1M tokens [input, output]. Estimates only: shown as "est." in the UI.
 * A model that is not listed has no estimate, rather than a wrong one.
 * shortcut: static table matched by model-name prefix; update when providers change prices.
 */
const PRICES: Array<[RegExp, number, number]> = [
  [/^gpt-4o-mini/, 0.15, 0.6],
  [/^gpt-4\.1-mini/, 0.4, 1.6],
  [/^gpt-4\.1-nano/, 0.1, 0.4],
  [/^gpt-4\.1/, 2, 8],
  [/^gpt-4o/, 2.5, 10],
  [/^gpt-6-luna/, 0.1, 0.5],
  [/^gpt-6\.1-terra/, 1, 5],
  [/^gpt-6(\.[12])?-sol/, 2, 10],
  [/^gpt-6\.[23]-astra/, 8, 40],
  [/^gpt-6-astra/, 10, 50],
  [/^gpt-5\.6-sol/, 5, 30],
  [/^gpt-5\.6-terra/, 2, 12],
  [/^gpt-5\.6-luna/, 0.2, 1.2],
  [/^gpt-5\.[45]-pro/, 30, 180],
  [/^gpt-5\.5/, 5, 30],
  [/^gpt-5\.4-mini/, 0.75, 4.5],
  [/^gpt-5\.4-nano/, 0.2, 1.25],
  [/^gpt-5\.4/, 2.5, 15],
  [/^gpt-5\.2-pro/, 21, 168],
  [/^gpt-5\.2/, 1.75, 14],
  [/^gpt-5\.1/, 1.25, 10],
  [/^gpt-5-mini/, 0.25, 2],
  [/^gpt-5-nano/, 0.05, 0.4],
  [/^gpt-5(?!\.|-pro)/, 1.25, 10],
  [/^claude-haiku-5-5/, 0.1, 0.5],
  [/^claude-haiku-4/, 1, 5],
  [/^claude-sonnet-5/, 2, 10],
  [/^claude-sonnet-4/, 3, 15],
  [/^claude-opus-5-5/, 4, 20],
  [/^claude-opus-(5|4-[5-8])/, 5, 25],
  [/^claude-fable-5-2/, 8, 40],
  [/^claude-fable-5/, 10, 50],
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
