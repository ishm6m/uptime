import Link from "next/link";
import { ArrowLeft02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ConnectGithubButton, GithubNotice } from "@/components/github-connect";
import { CreateWorkspaceForm, LoadDemoButton } from "@/components/workspace-forms";
import { listProviders } from "@/lib/ai/settings";
import { envProvider } from "@/lib/ai/settings";
import { listIntegrations } from "@/lib/integrations";
import { githubPicker } from "@/lib/integrations/github-app";
import { listProjects } from "@/lib/projects";
import { requireUser, requireWorkspace } from "@/lib/session";
import { listApiTokens, workspacesForUser } from "@/lib/workspaces";

export const metadata = { title: "Get started" };
export const dynamic = "force-dynamic";

export default async function Onboarding({ searchParams }: { searchParams: Promise<{ new?: string; github?: string }> }) {
  const user = await requireUser();
  const workspaces = await workspacesForUser(user.id);
  if (!workspaces.length || (await searchParams).new) {
    return (
      <div className="auth">
        <div className="auth-card">
          <span className="brand">
            <span className="brand-mark" /> Uptime
          </span>
          <div className="stack" style={{ ["--gap" as string]: "6px" }}>
            <span className="eyebrow">Step 1</span>
            <h1>Create a workspace</h1>
          </div>
          <CreateWorkspaceForm />
          {workspaces.length > 0 && (
            <Link href="/app" className="small muted row" style={{ ["--gap" as string]: "6px" }}>
              <HugeiconsIcon icon={ArrowLeft02Icon} size={14} aria-hidden /> Back to {workspaces[0].name}
            </Link>
          )}
        </div>
      </div>
    );
  }

  const { ctx } = await requireWorkspace();
  const projects = (await listProjects(ctx)).filter((p) => !p.is_demo);
  const integrations = (await listIntegrations(ctx)).filter((i) => projects.some((p) => p.id === i.project_id));
  const providers = await listProviders(ctx);
  const picker = await githubPicker(ctx);
  const tokens = (await listApiTokens(ctx)).filter((t) => !t.revoked_at);
  const first = projects[0];
  const has = (k: string) => integrations.some((i) => i.kind === k);
  const checked = projects.some((p) => p.checks > 0 && p.health !== "unknown");

  const addApp = { done: projects.length > 0, title: "Add your application", why: "Pick a repository and add its production URL.", href: "/app/projects/new", cta: "Add project" };
  const steps: Array<{ done: boolean; title: string; why: string; href?: string; cta?: string; connect?: boolean }> = [
    { done: true, title: "Create a workspace", why: "Holds projects, credentials and AI settings. Data is isolated per workspace." },
    { done: picker.accounts > 0 || has("github"), title: "Connect GitHub", why: `Choose which repositories Uptime can see. It reads commits, and creates issues only when you click Create.${picker.firstTime ? " GitHub will also ask you to create a connection for this workspace, once." : ""}`, connect: true },
    addApp,
    { done: has("sentry") || has("vercel"), title: "Connect Sentry and/or Vercel", why: "Signed webhooks deliver errors and deployments. Uptime never asks for account ownership.", href: first ? `/app/projects/${first.id}/integrations#sentry` : undefined, cta: "Connect" },
    { done: checked, title: "Run a first health check", why: "An HTTP check on your production URL. Two consecutive failures open an issue.", href: first ? `/app/projects/${first.id}/integrations#checks` : undefined, cta: "Add check" },
    { done: providers.length > 0 || Boolean(envProvider()), title: "Choose an AI model (optional)", why: "Bring your own key (OpenAI, Anthropic, Gemini) or run locally with Ollama. You can disable AI entirely.", href: "/app/settings/ai", cta: "Configure" },
    { done: tokens.length > 0, title: "Connect your coding agent (optional)", why: "Give Claude Code or Codex read access to issues and fix packets over MCP.", href: "/app/agents", cta: "Set up" },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <div className="page-head">
        <div>
          <span className="brand">
            <span className="brand-mark" /> Uptime
          </span>
          <h1 style={{ marginTop: 22 }}>Set up {workspaces.find((w) => w.id === ctx.workspaceId)?.name}</h1>
          <p className="sub">
            {doneCount} of {steps.length} done. Each step explains what access it needs and why.
          </p>
        </div>
        <Link href="/app" className="btn btn-primary">
          Go to dashboard
        </Link>
      </div>
      <GithubNotice result={(await searchParams).github} />
      <section className="panel">
        {steps.map((s, i) => (
          <div key={s.title} className="item" style={{ ["--cols" as string]: "28px 1fr auto" }}>
            <span className={`badge ${s.done ? "badge-ok" : "badge-outline"}`} style={{ width: 22, height: 22, padding: 0, justifyContent: "center" }}>
              {s.done ? <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={3} /> : i + 1}
            </span>
            <div>
              <div className="item-title" style={{ color: s.done ? "var(--fg-3)" : undefined }}>
                {s.title}
              </div>
              <div className="small muted" style={{ marginTop: 2 }}>
                {s.why}
              </div>
            </div>
            {!s.done && s.connect && ctx.role !== "member" ? (
              <ConnectGithubButton next="/app/onboarding" />
            ) : !s.done && s.href ? (
              <Link href={s.href} className="btn btn-sm">
                {s.cta}
              </Link>
            ) : (
              !s.done && <span className="small faint">{s.connect ? "Ask an admin" : "Add a project first"}</span>
            )}
          </div>
        ))}
      </section>
      <section className="panel panel-pad spread wrap">
        <div>
          <h2>Just looking?</h2>
          <p className="muted small" style={{ marginTop: 4 }}>
            Load a sample project with labelled demo errors and deployments. It never mixes with real data and can be removed in one click.
          </p>
        </div>
        <LoadDemoButton />
      </section>
    </div>
  );
}
