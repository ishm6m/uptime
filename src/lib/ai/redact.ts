/** Remove secrets and personal data before anything is sent to a model provider. */
const RULES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED:private_key]"],
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>]+/gi, "[REDACTED:connection_string]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED:jwt]"],
  [/\b(?:sk|pk|rk)-(?:proj-|ant-|live_|test_)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED:api_key]"],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "[REDACTED:api_key]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, "[REDACTED:github_token]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED:slack_token]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED:aws_key]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[REDACTED:google_key]"],
  [/\bupt_[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:uptime_token]"],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 [REDACTED:credential]"],
  [/((?:password|passwd|secret|token|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"'&,;]{4,}/gi, "$1[REDACTED:secret]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED:email]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED:ip]"],
];

export function redact(s: string): string {
  return RULES.reduce((acc, [re, rep]) => acc.replace(re, rep), s);
}

/** Deep-redact every string in a JSON-like value. */
export function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redact(v) as T;
  if (Array.isArray(v)) return v.map(redactDeep) as T;
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)])) as T;
  return v;
}
