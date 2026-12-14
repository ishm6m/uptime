/** Remove secrets and personal data before text leaves Uptime: to a model, a coding agent (fix packet, MCP) or GitHub. */
const RULES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED:private_key]"],
  [/\b(?:postgres(?:ql)?|mysql|mariadb|mssql|sqlserver|cockroachdb|clickhouse|mongodb|rediss?|amqps?)(?:\+\w+)?:\/\/[^\s"'<>]+/gi, "[REDACTED:connection_string]"],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s\/@"'<>]*:[^\s@"'<>]+@/gi, "$1[REDACTED:credentials]@"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED:jwt]"],
  [/\b(?:sk|pk|rk)-(?:proj-|ant-|live_|test_)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED:api_key]"],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "[REDACTED:api_key]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, "[REDACTED:github_token]"],
  [/\b(?:glpat-|npm_)[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:token]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED:slack_token]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED:aws_key]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[REDACTED:google_key]"],
  [/\bupt_[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:uptime_token]"],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 [REDACTED:credential]"],
  [/((?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|(?:access|private|encryption|signing)[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"'&,;]{4,}/gi, "$1[REDACTED:secret]"],
  [/([?&](?:key|sig|signature|auth|code)=)[^\s"'&#]{4,}/gi, "$1[REDACTED:secret]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED:email]"],
];
const IP: (typeof RULES)[number] = [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED:ip]"];

export function redact(s: string, keepIps = false): string {
  return (keepIps ? RULES : [...RULES, IP]).reduce((acc, [re, rep]) => acc.replace(re, rep), s);
}

/** Deep-redact every string in a JSON-like value. `keepIps` names the fields whose IP addresses stay (links that must work). */
export function redactDeep<T>(v: T, keepIps?: RegExp, key = ""): T {
  if (typeof v === "string") return redact(v, keepIps?.test(key)) as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, keepIps, key)) as T;
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, keepIps, k)])) as T;
  return v;
}
