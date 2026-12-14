import Link from "next/link";
import { GithubIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowLink } from "@/components/ui";

export const REPO_URL = "https://github.com/ishm6m/uptime";

export function GithubButton({ children, className }: { children: string; className: string }) {
  return (
    <a href={REPO_URL} target="_blank" rel="noopener" className={className}>
      <HugeiconsIcon icon={GithubIcon} size={16} aria-hidden />
      <span>{children}<span className="sr-only"> (opens in a new tab)</span></span>
    </a>
  );
}

export function SiteHeader() {
  return (
    <header className="site-head">
      <Link href="/" className="brand">
        <span className="brand-mark" /> Uptime
      </Link>
      <nav aria-label="Main">
        <Link href="/#product">Product</Link>
        <Link href="/#how">How it works</Link>
        <Link href="/#integrations">Integrations</Link>
        <Link href="/docs/security">Security</Link>
        <Link href="/docs">Docs</Link>
      </nav>
      <div className="row">
        <GithubButton className="btn btn-ghost">GitHub</GithubButton>
        <Link href="/#install" className="btn btn-primary site-install">Install</Link>
      </div>
    </header>
  );
}

const COLUMNS: Array<[string, Array<[string, string]>]> = [
  ["Guides", [["Self-hosting", "/docs/self-hosting"], ["Coding agents (MCP)", "/docs/mcp"], ["Integrations", "/docs/integrations"]]],
  ["Architecture", [["Product", "/docs/product"], ["System", "/docs/system"], ["Database", "/docs/database"], ["AI", "/docs/ai"]]],
  ["Project", [["Security", "/docs/security"], ["Contributing", "/docs/contributing"], ["Roadmap", "/docs/roadmap"], ["Decisions", "/docs/decisions"]]],
];

export function SiteFooter() {
  return (
    <footer className="site-foot wrap-x">
      <div className="rule" />
      <div className="lp-bar">
        <span>
          <strong>You run it.</strong> Uptime has no hosted version and no account to create here.
        </span>
        <span>
          <ArrowLink href="/docs/self-hosting">Self-host</ArrowLink>
          <ArrowLink href="/docs">Docs</ArrowLink>
        </span>
      </div>
      <div className="foot-cols">
        <div>
          <Link href="/" className="brand" style={{ color: "var(--fg)" }}>
            <span className="brand-mark" /> Uptime
          </Link>
          <p>Watches the software you built with coding agents, and verifies the fixes.</p>
          <div className="row wrap">
            <Link href="/#install" className="btn btn-primary">Install Uptime</Link>
            <GithubButton className="btn btn-ghost">View on GitHub</GithubButton>
          </div>
        </div>
        {COLUMNS.map(([title, links]) => (
          <nav key={title} aria-label={title}>
            <p>{title}</p>
            {links.map(([label, href]) => (
              <Link key={href} href={href}>{label}</Link>
            ))}
          </nav>
        ))}
      </div>
      <div className="foot-end">
        <span>
          Free and open source under the <a href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noopener" className="link">MIT license<span className="sr-only"> (opens in a new tab)</span></a>.
        </span>
        <span>
          Built by <a href="https://ishmam.im" target="_blank" rel="noopener" className="link">Ishmam<span className="sr-only"> (opens in a new tab)</span></a>
        </span>
      </div>
    </footer>
  );
}
