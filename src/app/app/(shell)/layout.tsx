import Link from "next/link";
import { AiBrain01Icon, Book02Icon, DashboardSquare01Icon, Logout03Icon, PlusSignIcon, Robot01Icon, Settings01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { signOutAction } from "@/app/actions";
import { NavToggle } from "@/components/client";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { NavLink } from "@/components/nav-link";
import { HealthStatus, Demo } from "@/components/ui";
import { listProjects } from "@/lib/projects";
import { requireWorkspace } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function ShellLayout({ children }: { children: React.ReactNode }) {
  const { user, ctx, workspaces } = await requireWorkspace();
  const projects = await listProjects(ctx);
  return (
    <div className="shell">
      <div className="mobile-bar">
        <Link href="/app" className="brand">
          <span className="brand-mark" /> Uptime
        </Link>
        <NavToggle />
      </div>
      <aside className="sidebar">
        <Link href="/app" className="brand" style={{ padding: "4px 12px" }}>
          <span className="brand-mark" /> Uptime
        </Link>
        <WorkspaceSwitcher current={ctx.workspaceId} workspaces={workspaces} />
        <nav className="nav" aria-label="Main">
          {ctx.role !== "member" && (
            <Link href="/app/projects/new" className="nav-new">
              <HugeiconsIcon icon={PlusSignIcon} size={12} strokeWidth={3} aria-hidden /> New project
            </Link>
          )}
          <NavLink href="/app" exact>
            <HugeiconsIcon icon={DashboardSquare01Icon} size={16} /> Overview
          </NavLink>
        </nav>
        <nav className="nav" aria-label="Projects">
          <div className="nav-label eyebrow">Projects</div>
          {projects.map((p) => (
            <NavLink key={p.id} href={`/app/projects/${p.id}`}>
              <HealthStatus health={p.health} label="" />
              <span className="truncate grow">{p.name}</span>
              {p.is_demo && <Demo />}
            </NavLink>
          ))}
        </nav>
        <nav className="nav" aria-label="Settings">
          <div className="nav-label eyebrow">Workspace</div>
          <NavLink href="/app/agents">
            <HugeiconsIcon icon={Robot01Icon} size={16} /> Coding agents (MCP)
          </NavLink>
          <NavLink href="/app/settings/ai">
            <HugeiconsIcon icon={AiBrain01Icon} size={16} /> AI models
          </NavLink>
          <NavLink href="/app/settings" exact>
            <HugeiconsIcon icon={Settings01Icon} size={16} /> Settings
          </NavLink>
          <a href="https://github.com/ishm6m/uptime#documentation" target="_blank" rel="noopener">
            <HugeiconsIcon icon={Book02Icon} size={16} /> Docs<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </nav>
        <div className="sidebar-foot">
          <span className="avatar" aria-hidden>{user.email[0]}</span>
          <span className="small truncate grow" title={user.email}>{user.email}</span>
          <form action={signOutAction}>
            <button className="btn btn-sm btn-icon" aria-label="Sign out" title="Sign out">
              <HugeiconsIcon icon={Logout03Icon} size={14} aria-hidden />
            </button>
          </form>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
