/** Runs once per server start, before the first request. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") (await import("./instrumentation-node")).start();
}
