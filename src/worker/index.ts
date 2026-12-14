// Standalone worker process. `node dist/worker.mjs` runs jobs; `node dist/worker.mjs migrate` only migrates;
// `node dist/worker.mjs set-password <email>` creates an account or replaces its password.
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { publicMessage } from "@/lib/errors";
import { loop } from "./runner";

if (!process.env.DATABASE_URL) {
  // PGlite is single-process: the worker runs inline in the web server instead (see instrumentation.ts)
  console.error("The standalone worker needs DATABASE_URL (PostgreSQL). Without it, `npm run dev`/`npm start` runs the worker inline.");
  process.exit(1);
}

const d = await db(); // connects and applies pending migrations
if (process.argv[2] === "migrate") {
  console.log("migrations applied");
  await d.close();
  process.exit(0);
}

if (process.argv[2] === "set-password") {
  const r = await setPassword(process.argv[3] ?? "").catch((e) => {
    console.error(`${publicMessage(e)}\nUsage: node worker.mjs set-password <email>`);
    process.exit(1);
  });
  console.log(`${r.created ? "Account created" : "Password replaced, sessions ended"}: ${r.email}\nPassword: ${r.password}`);
  await d.close();
  process.exit(0);
}

const ac = new AbortController();
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => ac.abort());
// the container health check reads this file's age (docker-compose.yml)
await loop(ac.signal, {}, () => writeFile(path.join(tmpdir(), "uptime-worker-alive"), ""));
await d.close();
process.exit(0);
