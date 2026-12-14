"use server";

// Every action re-authenticates and re-authorizes: server actions are reachable by direct POST.
// Next.js rejects cross-origin action calls (Origin vs Host), which is our CSRF protection.

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { askProject, diagnoseIssue } from "@/lib/ai/diagnose";
import { addProvider, discoverModels, removeProvider, setDefaultProvider, testProvider, updateProviderModel } from "@/lib/ai/settings";
import type { ProviderKind } from "@/lib/ai/providers";
import { signIn, signOut, signUp } from "@/lib/auth";
import { createCheck, deleteCheck, runCheck, setCheckEnabled } from "@/lib/checks";
import { clearDemo, loadDemo } from "@/lib/demo";
import { publicMessage } from "@/lib/errors";
import { connectIntegration, createIssueOnGithub, disconnectIntegration, requestVercelSync, revealWebhookSecret, type Kind } from "@/lib/integrations";
import { disconnectGithubAccount, installationFor, removeGithubApp, startGithubConnect } from "@/lib/integrations/github-app";
import { markFixDeployed, reportFix, transition, type IssueAction } from "@/lib/issues";
import { createProject, deleteProject, updateProject } from "@/lib/projects";
import { clearSessionCookie, clientIp, requireUser, requireWorkspace, requireWorkspaceOf, sessionToken, setGithubFlowCookie, setSessionCookie, setWorkspaceCookie } from "@/lib/session";
import { addMember, createApiToken, createWorkspace, revokeApiToken, updateWorkspace, workspacesForUser, type Role } from "@/lib/workspaces";

export type ActionState =
  | { ok?: boolean; error?: string; message?: string; secret?: string; secretLabel?: string; data?: unknown }
  | undefined;

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};
const bool = (fd: FormData, k: string) => fd.get(k) === "on" || fd.get(k) === "true";

async function act(fn: () => Promise<ActionState | void>): Promise<ActionState> {
  try {
    const r = await fn();
    revalidatePath("/app", "layout");
    return r ?? { ok: true };
  } catch (e) {
    unstable_rethrow(e); // redirect()/notFound() must propagate
    return { error: publicMessage(e) };
  }
}

// ── auth ──────────────────────────────────────────────────────

export async function signUpAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const r = await act(async () => {
    const { token } = await signUp({ email: str(fd, "email"), password: str(fd, "password"), name: str(fd, "name") }, await clientIp());
    await setSessionCookie(token);
  });
  if (r?.error) return r;
  redirect("/app/onboarding");
}

export async function signInAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const r = await act(async () => {
    const { token } = await signIn({ email: str(fd, "email"), password: str(fd, "password") }, await clientIp());
    await setSessionCookie(token);
  });
  if (r?.error) return r;
  const next = str(fd, "next");
  redirect(next.startsWith("/app") ? next : "/app");
}

export async function signOutAction() {
  await signOut(await sessionToken());
  await clearSessionCookie();
  redirect("/login");
}

// ── workspaces ────────────────────────────────────────────────

export async function createWorkspaceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  const r = await act(async () => {
    const user = await requireUser();
    id = (await createWorkspace(user.id, str(fd, "name"))).id;
    await setWorkspaceCookie(id);
  });
  if (r?.error) return r;
  redirect("/app/onboarding");
}

export async function switchWorkspaceAction(fd: FormData) {
  const user = await requireUser();
  const id = str(fd, "workspace");
  if ((await workspacesForUser(user.id)).some((w) => w.id === id)) await setWorkspaceCookie(id);
  redirect("/app");
}

export async function updateWorkspaceAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await updateWorkspace(ctx, { name: str(fd, "name"), ai_enabled: bool(fd, "ai_enabled"), observation_minutes: Number(str(fd, "observation_minutes")) });
    return { ok: true, message: "Workspace settings saved." };
  });
}

export async function addMemberAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await addMember(ctx, str(fd, "email"), (str(fd, "role") || "member") as Role);
    return { ok: true, message: "Member added." };
  });
}

export async function createTokenAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    const { token } = await createApiToken(ctx, str(fd, "name"));
    return { ok: true, secret: token, secretLabel: "API token" };
  });
}

export async function revokeTokenAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await revokeApiToken(ctx, str(fd, "id"));
    return { ok: true, message: "Token revoked. Agents using it lose access immediately." };
  });
}

export async function loadDemoAction(_: ActionState) {
  let id = "";
  const r = await act(async () => {
    const { ctx } = await requireWorkspace("admin");
    id = await loadDemo(ctx);
  });
  if (r?.error) return r;
  redirect(`/app/projects/${id}`);
}

export async function clearDemoAction(_: ActionState) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await clearDemo(ctx);
    return { ok: true, message: "Demo data removed." };
  });
}

// ── projects ──────────────────────────────────────────────────

export async function createProjectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  let github = "";
  const r = await act(async () => {
    const { ctx } = await requireWorkspace("admin");
    id = (await createProject(ctx, { name: str(fd, "name"), production_url: str(fd, "production_url"), repo_full_name: str(fd, "repo_full_name") })).id;
    const url = str(fd, "production_url");
    if (url && bool(fd, "add_check")) await createCheck(ctx, id, { url, interval_seconds: 300 });
    const repo = str(fd, "repo_full_name");
    if (repo && (await installationFor(ctx, repo))) {
      // the project is already saved: report a GitHub problem on the next page instead of failing the form
      github = await connectIntegration(ctx, id, "github", { repo }).then(
        () => "connected",
        (e) => {
          console.error(JSON.stringify({ component: "github-connect", project: id, error: e instanceof Error ? e.message : String(e) }));
          return "failed";
        },
      );
    }
  });
  if (r?.error) return r;
  redirect(`/app/projects/${id}/integrations?new=1${github && `&github=${github}`}`);
}

export async function updateProjectAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const id = str(fd, "id");
    const { ctx } = await requireWorkspaceOf("projects", id, "admin");
    await updateProject(ctx, id, { name: str(fd, "name"), production_url: str(fd, "production_url"), repo_full_name: str(fd, "repo_full_name") });
    return { ok: true, message: "Project saved." };
  });
}

export async function deleteProjectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const r = await act(async () => {
    const id = str(fd, "id");
    const { ctx } = await requireWorkspaceOf("projects", id, "admin");
    await deleteProject(ctx, id);
  });
  if (r?.error) return r;
  redirect("/app");
}

// ── integrations & checks ─────────────────────────────────────

/**
 * Sends the browser to GitHub; /api/github/callback brings it back to `next`.
 * Creating the app needs a form POST to github.com, which a redirect can't do, so that case is returned to the button.
 */
export async function connectGithubAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let url = "";
  const r = await act(async () => {
    const projectId = str(fd, "project_id");
    const { ctx } = projectId ? await requireWorkspaceOf("projects", projectId, "admin") : await requireWorkspace("admin");
    const step = await startGithubConnect(ctx, str(fd, "next"), str(fd, "to") === "install" ? "install" : "authorize");
    await setGithubFlowCookie(step.cookie);
    if (step.manifest) return { ok: true, data: { url: step.url, manifest: step.manifest } };
    url = step.url;
  });
  if (r?.error || !url) return r;
  redirect(url);
}

export async function disconnectGithubAccountAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await disconnectGithubAccount(ctx, str(fd, "id"));
    return { ok: true, message: "Account disconnected. To remove Uptime's access completely, uninstall the app in your GitHub settings." };
  });
}

export async function removeGithubAppAction(_: ActionState) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await removeGithubApp(ctx);
    return { ok: true, message: "GitHub app removed from Uptime. Delete it in your GitHub developer settings too." };
  });
}

export async function connectIntegrationAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const projectId = str(fd, "project_id");
    const kind = str(fd, "kind") as Kind;
    const { ctx } = await requireWorkspaceOf("projects", projectId, "admin");
    const raw = Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && v.trim() !== "" && !k.startsWith("$") && k !== "project_id" && k !== "kind"));
    const r = await connectIntegration(ctx, projectId, kind, raw);
    return { ok: true, message: [`Connected.`, r.detail, r.webhookUrl ? `Webhook URL: ${r.webhookUrl}` : ""].filter(Boolean).join(" ") };
  });
}

export async function disconnectIntegrationAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspaceOf("projects", str(fd, "project_id"), "admin");
    await disconnectIntegration(ctx, str(fd, "id"));
    return { ok: true, message: "Disconnected. Revoke the token at the provider too if you no longer need it." };
  });
}

export async function revealSecretAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspaceOf("projects", str(fd, "project_id"), "admin");
    return { ok: true, secret: await revealWebhookSecret(ctx, str(fd, "id")), secretLabel: "Webhook signing secret" };
  });
}

export async function syncVercelAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspaceOf("projects", str(fd, "project_id"), "admin");
    await requestVercelSync(ctx, str(fd, "id"));
    return { ok: true, message: "Sync queued. Deployments appear within a few seconds." };
  });
}

export async function createCheckAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const projectId = str(fd, "project_id");
    const { ctx } = await requireWorkspaceOf("projects", projectId, "admin");
    const { id } = await createCheck(ctx, projectId, {
      url: str(fd, "url"),
      interval_seconds: Number(str(fd, "interval_seconds") || 300),
      expected_status: Number(str(fd, "expected_status") || 200),
      timeout_ms: Number(str(fd, "timeout_ms") || 10000),
      expected_text: str(fd, "expected_text"),
    });
    const r = await runCheck(ctx.workspaceId, id);
    return r?.ok
      ? { ok: true, message: `Check added. First result: HTTP ${r.statusCode} in ${r.latencyMs} ms.` }
      : { ok: true, message: `Check added, but the first run failed: ${r?.error ?? "unknown error"}. Uptime opens an issue after 2 consecutive failures.` };
  });
}

export async function runCheckAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspaceOf("projects", str(fd, "project_id"));
    const r = await runCheck(ctx.workspaceId, str(fd, "id"));
    if (!r) return { error: "Check is paused or no longer exists." };
    return r.ok ? { ok: true, message: `Passing: HTTP ${r.statusCode} in ${r.latencyMs} ms.` } : { error: `Failing: ${r.error}` };
  });
}

export async function toggleCheckAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspaceOf("projects", str(fd, "project_id"), "admin");
    await setCheckEnabled(ctx, str(fd, "id"), bool(fd, "enabled"));
  });
}

export async function deleteCheckAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspaceOf("projects", str(fd, "project_id"), "admin");
    await deleteCheck(ctx, str(fd, "id"));
  });
}

// ── issues ────────────────────────────────────────────────────

export async function issueTransitionAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const id = str(fd, "id");
    const { ctx } = await requireWorkspaceOf("issues", id);
    await transition(ctx, id, str(fd, "action") as IssueAction);
  });
}

export async function reportFixAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const id = str(fd, "id");
    const { ctx, user } = await requireWorkspaceOf("issues", id);
    const r = await reportFix(ctx, id, { summary: str(fd, "summary"), commit_sha: str(fd, "commit_sha") || null, pr_url: str(fd, "pr_url") || null, deployed: bool(fd, "deployed") }, `user:${user.email}`);
    return { ok: true, message: r.plan };
  });
}

export async function markDeployedAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const id = str(fd, "id");
    const { ctx } = await requireWorkspaceOf("issues", id);
    const r = await markFixDeployed(ctx, id);
    return { ok: true, message: r.plan };
  });
}

export async function diagnoseAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const id = str(fd, "id");
    const { ctx } = await requireWorkspaceOf("issues", id);
    // explicit user request: run now so the result is on the page when the action returns
    const r = await diagnoseIssue(ctx.workspaceId, id, "user");
    if (r.status === "failed") return { error: r.error };
    if (r.status === "skipped") return { error: "Diagnosis skipped: AI is disabled or no model is configured (Settings → AI providers)." };
    return { ok: true, message: "Diagnosis updated." };
  });
}

export async function createGithubIssueAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const id = str(fd, "id");
    const { ctx } = await requireWorkspaceOf("issues", id);
    const r = await createIssueOnGithub(ctx, id, { title: str(fd, "title"), body: str(fd, "body") });
    return { ok: true, message: `Created GitHub issue #${r.number}: ${r.url}` };
  });
}

export async function askAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const projectId = str(fd, "project_id");
    const { ctx } = await requireWorkspaceOf("projects", projectId);
    const r = await askProject(ctx, projectId, str(fd, "question"), str(fd, "issue_id") || null);
    return { ok: true, data: { ...r, question: str(fd, "question") } };
  });
}

// ── AI providers ──────────────────────────────────────────────

export async function addProviderAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await addProvider(ctx, {
      kind: str(fd, "kind") as ProviderKind,
      label: str(fd, "label") || undefined,
      base_url: str(fd, "base_url") || null,
      model: str(fd, "model"),
      api_key: str(fd, "api_key") || null,
      json_mode: str(fd, "json_mode") !== "off",
      make_default: bool(fd, "make_default"),
    });
    return { ok: true, message: "Provider saved. Run “Test” to confirm it works." };
  });
}

export async function discoverModelsAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    const models = await discoverModels(ctx, { kind: str(fd, "kind") as ProviderKind, base_url: str(fd, "base_url") || null, api_key: str(fd, "api_key") || null });
    return { ok: true, data: { models } };
  });
}

export async function testProviderAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    const r = await testProvider(ctx, str(fd, "id"));
    return r.ok ? { ok: true, message: `Connection works (${r.latencyMs} ms).` } : { error: r.error ?? "Test failed" };
  });
}

export async function setDefaultProviderAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await setDefaultProvider(ctx, str(fd, "id"));
  });
}

export async function updateModelAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await updateProviderModel(ctx, str(fd, "id"), str(fd, "model"));
    return { ok: true, message: "Model updated." };
  });
}

export async function removeProviderAction(_: ActionState, fd: FormData) {
  return act(async () => {
    const { ctx } = await requireWorkspace("admin");
    await removeProvider(ctx, str(fd, "id"));
    return { ok: true, message: "Provider and its stored key removed." };
  });
}

