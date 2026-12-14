"use client";

import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { switchWorkspaceAction } from "@/app/actions";

export function WorkspaceSwitcher({ current, workspaces }: { current: string; workspaces: Array<{ id: string; name: string; role: string }> }) {
  return (
    <form action={switchWorkspaceAction}>
      <label className="sr-only" htmlFor="ws">
        Workspace
      </label>
      <select id="ws" name="workspace" className="select" defaultValue={current} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name} · {w.role}
          </option>
        ))}
      </select>
      <noscript>
        <button className="btn btn-sm">Switch</button>
      </noscript>
      <a href="/app/onboarding?new=1" className="row small muted" style={{ display: "inline-flex", padding: "6px 8px 0" }}>
        <HugeiconsIcon icon={PlusSignIcon} size={12} aria-hidden /> New workspace
      </a>
    </form>
  );
}
