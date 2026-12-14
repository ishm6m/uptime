import { beforeAll, describe, expect, it } from "vitest";
import { setPassword, signIn, signOut, signUp, userFromSession } from "@/lib/auth";
import { createProject } from "@/lib/projects";
import { addMember, createApiToken, members, ctxFromApiToken, requireMember, revokeApiToken } from "@/lib/workspaces";
import { freshDb, setup } from "./helpers";

beforeAll(freshDb);

describe("authentication", () => {
  it("signs up, signs in, resolves and ends sessions", async () => {
    const { token } = await signUp({ email: "Maya@Example.com", password: "correct horse battery", name: "Maya" });
    expect((await userFromSession(token))?.email).toBe("maya@example.com");
    const again = await signIn({ email: "maya@example.com", password: "correct horse battery" });
    expect(again.user.name).toBe("Maya");
    await signOut(token);
    expect(await userFromSession(token)).toBeNull();
  });
  it("rejects wrong passwords, duplicates and weak passwords", async () => {
    await expect(signIn({ email: "maya@example.com", password: "nope-nope-nope" })).rejects.toThrow(/incorrect/);
    await expect(signIn({ email: "nobody@example.com", password: "nope-nope-nope" })).rejects.toThrow(/incorrect/);
    await expect(signUp({ email: "maya@example.com", password: "another-long-one" })).rejects.toThrow(/already exists/);
    await expect(signUp({ email: "short@example.com", password: "short" })).rejects.toThrow(/10 characters/);
  });
  it("rate limits sign-in attempts", async () => {
    for (let i = 0; i < 10; i++) await signIn({ email: "victim@example.com", password: "x".repeat(10) }, `ip-${i}`).catch(() => {});
    await expect(signIn({ email: "victim@example.com", password: "x".repeat(10) }, "fresh-ip")).rejects.toThrow(/Too many/);
  });
  it("closes sign-up after the first user unless it is explicitly open", async () => {
    delete process.env.UPTIME_ALLOW_SIGNUP;
    await expect(signUp({ email: "late@example.com", password: "a-long-password" })).rejects.toThrow(/closed/);
    process.env.UPTIME_ALLOW_SIGNUP = "true";
  });
  it("set-password creates an account, then replaces its password and ends its sessions", async () => {
    const first = await setPassword("Ops@Example.com");
    expect(first).toMatchObject({ email: "ops@example.com", created: true });
    const { token } = await signIn(first);
    const second = await setPassword("ops@example.com");
    expect(second.created).toBe(false);
    expect(await userFromSession(token)).toBeNull();
    await expect(signIn(first)).rejects.toThrow(/incorrect/);
    await signIn(second);
    await expect(setPassword("not-an-email")).rejects.toThrow();
  });
});

describe("authorization", () => {
  it("non-members are rejected, members cannot do admin actions", async () => {
    const a = await setup("A");
    const b = await setup("B");
    await expect(requireMember(b.user.id, a.ws.id)).rejects.toThrow(/not a member/);
    await addMember(a.ctx, b.user.email, "member");
    const asMember = await requireMember(b.user.id, a.ws.id);
    expect(asMember.role).toBe("member");
    await expect(createProject(asMember, { name: "x" })).rejects.toThrow(/admin role/);
    await expect(requireMember(b.user.id, a.ws.id, "admin")).rejects.toThrow(/admin role/);
  });
  it("only owners change owners and admins, and the last owner stays", async () => {
    const own = await setup("Own");
    const adm = await setup("Adm");
    const other = await setup("Other");
    await addMember(own.ctx, adm.user.email, "admin");
    await addMember(own.ctx, other.user.email, "admin");
    const admin = await requireMember(adm.user.id, own.ws.id, "admin");
    await expect(addMember(admin, own.user.email, "member")).rejects.toThrow(/owner role/);
    await expect(addMember(admin, other.user.email, "member")).rejects.toThrow(/owner role/);
    await expect(addMember(admin, adm.user.email, "owner")).rejects.toThrow(/owner role/);
    await expect(addMember(own.ctx, own.user.email, "admin")).rejects.toThrow(/at least one owner/);
    await expect(addMember(own.ctx, other.user.email, "root" as never)).rejects.toThrow();
    await addMember(own.ctx, other.user.email, "owner"); // with a second owner, the first may step down
    await addMember(own.ctx, own.user.email, "member");
    expect((await members(own.ctx)).filter((m) => m.role === "owner").map((m) => m.email)).toEqual([other.user.email]);
  });
  it("API tokens authenticate until revoked and are bound to one workspace", async () => {
    const a = await setup("Tok");
    const { id, token } = await createApiToken(a.ctx, "claude code");
    const ctx = await ctxFromApiToken(`Bearer ${token}`);
    expect(ctx.workspaceId).toBe(a.ws.id);
    expect(ctx.role).toBe("member");
    await expect(ctxFromApiToken("Bearer upt_notarealtokenatallxxxxxxx")).rejects.toThrow(/Invalid/);
    await expect(ctxFromApiToken(null)).rejects.toThrow(/Missing/);
    await revokeApiToken(a.ctx, id);
    await expect(ctxFromApiToken(`Bearer ${token}`)).rejects.toThrow(/revoked/);
  });
});
