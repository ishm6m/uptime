/** Error whose message is safe to show to the user. Anything else is reported generically. */
export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "bad_request",
  ) {
    super(message);
  }
}

export const notFound = (what = "Not found") => new AppError(what, 404, "not_found");
export const forbidden = (what = "You do not have permission to do that") => new AppError(what, 403, "forbidden");
export const unauthorized = (what = "Authentication required") => new AppError(what, 401, "unauthorized");

/** User-safe message. Unexpected errors are logged server-side (never swallowed) and replaced by a generic text. */
export function publicMessage(e: unknown): string {
  if (e instanceof AppError) return e.message;
  if (e && typeof e === "object" && "issues" in e && Array.isArray((e as { issues: unknown[] }).issues)) {
    const first = (e as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues[0];
    return first ? `${first.path.length ? `${first.path.join(".")}: ` : ""}${first.message}` : "Some fields are invalid.";
  }
  console.error(JSON.stringify({ level: "error", msg: "unexpected error", error: e instanceof Error ? e.stack ?? e.message : String(e) }));
  return "Something went wrong. The error was logged.";
}
