import { ArrowRight02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Health } from "@/lib/projects";

export const HEALTH_LABEL: Record<Health, string> = {
  healthy: "Healthy",
  degraded: "Degraded",
  critical: "Critical",
  unknown: "Unknown",
  not_configured: "Not configured",
};

export function HealthStatus({ health, label }: { health: Health; label?: string }) {
  return (
    <span className={`status st-${health}`}>
      <i aria-hidden />
      {label ?? HEALTH_LABEL[health]}
    </span>
  );
}

export function Severity({ s }: { s: string }) {
  return <span className={`sev sev-${s}`}>{s}</span>;
}

const STATUS_TONE: Record<string, string> = {
  new: "badge-info",
  open: "",
  investigating: "badge-info",
  fix_in_progress: "badge-warn",
  resolved: "badge-ok",
  reopened: "badge-bad",
  ignored: "badge-outline",
};
export function IssueStatus({ status, resolution }: { status: string; resolution?: string | null }) {
  const label = status === "resolved" ? (resolution === "verified" ? "Verified resolved" : "Resolved manually") : status.replaceAll("_", " ");
  return <span className={`badge ${status === "resolved" && resolution !== "verified" ? "badge-outline" : STATUS_TONE[status] ?? ""}`}>{label[0].toUpperCase() + label.slice(1)}</span>;
}

export function Verification({ v }: { v: string }) {
  if (v === "none") return null;
  const map: Record<string, [string, string]> = {
    pending: ["badge-warn", "Verifying"],
    passed: ["badge-ok", "Verified"],
    failed: ["badge-bad", "Verification failed"],
    inconclusive: ["badge-warn", "Not verified: not enough evidence"],
  };
  const [tone, label] = map[v] ?? ["", v];
  return (
    <span className={`badge ${tone}`}>
      <span className="dot" />
      {label}
    </span>
  );
}

export function DeployStatus({ status }: { status: string }) {
  const tone = status === "ready" ? "badge-ok" : status === "error" ? "badge-bad" : status === "building" ? "badge-info" : "badge-outline";
  return <span className={`badge ${tone}`}>{status[0].toUpperCase() + status.slice(1)}</span>;
}

export const Demo = ({ on = true }: { on?: boolean }) => (on ? <span className="badge badge-demo" title="Sample data, not real monitoring">DEMO</span> : null);

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Panel({ title, action, children, pad = false }: { title?: ReactNode; action?: ReactNode; children: ReactNode; pad?: boolean }) {
  return (
    <section className="panel">
      {title && (
        <div className="panel-head">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      {pad ? <div className="panel-body">{children}</div> : children}
    </section>
  );
}

export function ago(d: Date | string | null | undefined): string {
  if (!d) return "never";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.max(1, Math.round(f / 60))} min`;
    if (f < 86400) return `in ${Math.round(f / 3600)} h`;
    return `in ${Math.round(f / 86400)} d`;
  }
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(d).toISOString().slice(0, 10);
}

export const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");

export function ArrowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="arrow">
      {children} <HugeiconsIcon icon={ArrowRight02Icon} size={14} aria-hidden />
    </Link>
  );
}
