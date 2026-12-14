import { z } from "zod";
import { asSystem } from "./db";
import { hashPassword, randomToken, sha256, verifyPassword } from "./crypto";
import { AppError } from "./errors";
import { hit } from "./ratelimit";

export const SESSION_DAYS = 30;
export type User = { id: string; email: string; name: string };

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(10, "Password must be at least 10 characters").max(200),
  name: z.string().trim().max(100).optional(),
});

/** Anyone can create the first account. After that sign-up is closed unless UPTIME_ALLOW_SIGNUP=true. */
export async function signupState(): Promise<"first" | "open" | "closed"> {
  const [{ any }] = await asSystem((sql) => sql.query<{ any: boolean }>(`SELECT EXISTS (SELECT 1 FROM users) AS any`));
  return !any ? "first" : process.env.UPTIME_ALLOW_SIGNUP === "true" ? "open" : "closed";
}

export async function signUp(input: { email: string; password: string; name?: string }, ip = "local"): Promise<{ user: User; token: string }> {
  if (!(await hit(`signup:${ip}`, 10, 3600))) throw new AppError("Too many sign-up attempts. Try again later.", 429, "rate_limited");
  const parsed = Credentials.safeParse(input);
  if (!parsed.success) throw new AppError(parsed.error.issues[0].message);
  const { email, password, name } = parsed.data;
  if ((await signupState()) === "closed") throw new AppError("Sign-up is closed on this server. Ask its operator to create an account for you.", 403, "signup_disabled");
  return asSystem(async (sql) => {
    const exists = await sql.query(`SELECT 1 FROM users WHERE lower(email) = $1`, [email]);
    if (exists.length) throw new AppError("An account with that email already exists.", 409, "exists");
    const [user] = await sql.query<User>(
      `INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3) RETURNING id, email, name`,
      [email, name ?? "", await hashPassword(password)],
    );
    return { user, token: await createSession(user.id) };
  });
}

export async function signIn(input: { email: string; password: string }, ip = "local"): Promise<{ user: User; token: string }> {
  const email = String(input.email ?? "").trim().toLowerCase().slice(0, 254);
  if (!(await hit(`signin:${ip}`, 20, 600)) || !(await hit(`signin:${email}`, 10, 600)))
    throw new AppError("Too many sign-in attempts. Wait a few minutes.", 429, "rate_limited");
  const rows = await asSystem((sql) =>
    sql.query<User & { password_hash: string }>(`SELECT id, email, name, password_hash FROM users WHERE lower(email) = $1`, [email]),
  );
  // Always run scrypt so response time doesn't reveal whether the email exists.
  const ok = await verifyPassword(String(input.password ?? ""), rows[0]?.password_hash ?? "scrypt$AAAA$AAAA");
  if (!rows[0] || !ok) throw new AppError("Email or password is incorrect.", 401, "invalid_credentials");
  const { password_hash: _, ...user } = rows[0];
  return { user, token: await createSession(user.id) };
}

export async function createSession(userId: string): Promise<string> {
  const token = randomToken();
  await asSystem((sql) =>
    sql.query(`INSERT INTO sessions(id, user_id, expires_at) VALUES ($1,$2, now() + make_interval(days => $3))`, [
      sha256(token),
      userId,
      SESSION_DAYS,
    ]),
  );
  return token;
}

export async function userFromSession(token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const rows = await asSystem((sql) =>
    sql.query<User>(
      `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.expires_at > now()`,
      [sha256(token)],
    ),
  );
  return rows[0] ?? null;
}

/**
 * Operator command (`node worker.mjs set-password <email>`): there is no email delivery, so this is how accounts are
 * created while sign-up is closed, and how forgotten passwords are replaced. Ends the account's sessions.
 */
export async function setPassword(rawEmail: string): Promise<{ email: string; password: string; created: boolean }> {
  const email = Credentials.shape.email.parse(rawEmail);
  const password = randomToken(15);
  const hash = await hashPassword(password);
  const created = await asSystem((sql) =>
    sql.transaction(async (t) => {
      const [u] = await t.query<{ id: string }>(`UPDATE users SET password_hash=$2 WHERE lower(email)=$1 RETURNING id`, [email, hash]);
      if (u) await t.query(`DELETE FROM sessions WHERE user_id=$1`, [u.id]);
      else await t.query(`INSERT INTO users(email, password_hash) VALUES ($1,$2)`, [email, hash]);
      return !u;
    }),
  );
  return { email, password, created };
}

export async function signOut(token: string | undefined) {
  if (token) await asSystem((sql) => sql.query(`DELETE FROM sessions WHERE id = $1`, [sha256(token)]));
}
