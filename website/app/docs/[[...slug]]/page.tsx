import { readFile } from "node:fs/promises";
import path from "node:path";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Marked } from "marked";
import { REPO_URL, SiteFooter, SiteHeader } from "../../../components/site";

// slug → repository file. Docs are rendered from the same markdown that ships in the repo.
const DOCS: Array<{ slug: string; file: string; title: string; group: string }> = [
  { slug: "self-hosting", file: "docs/SELF_HOSTING.md", title: "Self-hosting", group: "Guides" },
  { slug: "mcp", file: "docs/MCP.md", title: "Coding agents (MCP)", group: "Guides" },
  { slug: "integrations", file: "docs/INTEGRATION_ARCHITECTURE.md", title: "Integrations", group: "Guides" },
  { slug: "security", file: "SECURITY.md", title: "Security", group: "Guides" },
  { slug: "contributing", file: "CONTRIBUTING.md", title: "Contributing", group: "Guides" },
  { slug: "roadmap", file: "docs/ROADMAP.md", title: "Roadmap", group: "Guides" },
  { slug: "product", file: "docs/PRODUCT_ARCHITECTURE.md", title: "Product", group: "Architecture" },
  { slug: "system", file: "docs/SYSTEM_ARCHITECTURE.md", title: "System architecture", group: "Architecture" },
  { slug: "database", file: "docs/DATABASE_SCHEMA.md", title: "Database schema", group: "Architecture" },
  { slug: "ai", file: "docs/AI_ARCHITECTURE.md", title: "AI architecture", group: "Architecture" },
  { slug: "decisions", file: "docs/DECISIONS.md", title: "Decisions", group: "Architecture" },
];

/** Links between files in the repository become links between pages here, or to GitHub when there is no page. */
function href(file: string, link: string) {
  if (/^(https?:|mailto:|#)/.test(link)) return link;
  const [target, hash] = link.split("#");
  const repoPath = path.posix.join(path.posix.dirname(file), target);
  const page = DOCS.find((d) => d.file === repoPath);
  return (page ? `/docs/${page.slug}` : `${REPO_URL}/blob/main/${repoPath}`) + (hash ? `#${hash}` : "");
}

async function render(file: string) {
  const markdown = await readFile(path.join(/* turbopackIgnore: true */ process.cwd(), file), "utf8");
  return new Marked({
    walkTokens: (t) => {
      if (t.type === "link") t.href = href(file, t.href);
    },
    renderer: {
      // same ids as GitHub, so links to sections work in both places
      heading({ tokens, depth, text }) {
        const id = text.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      code: ({ lang }) => lang === "mermaid" && `<p><a href="${REPO_URL}/blob/main/${file}">See the diagram on GitHub</a></p>\n`,
    },
  }).parse(markdown);
}

export const dynamicParams = false;

export function generateStaticParams() {
  return [{ slug: [] }, ...DOCS.map((d) => ({ slug: [d.slug] }))];
}

export async function generateMetadata({ params }: { params: Promise<{ slug?: string[] }> }) {
  const slug = (await params).slug?.[0];
  return { title: DOCS.find((d) => d.slug === slug)?.title ?? "Docs" };
}

export default async function Docs({ params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  if (slug && slug.length > 1) notFound();
  const doc = slug?.[0] ? DOCS.find((d) => d.slug === slug[0]) : null;
  if (slug?.[0] && !doc) notFound();
  const html = doc ? await render(doc.file) : null;

  return (
    <div className="site">
      <SiteHeader />
      <main className="docs">
        <aside className="docs-nav">
          {["Guides", "Architecture"].map((g) => (
            <nav key={g} className="nav">
              <div className="nav-label eyebrow">{g}</div>
              {DOCS.filter((d) => d.group === g).map((d) => (
                <Link key={d.slug} href={`/docs/${d.slug}`} aria-current={doc?.slug === d.slug ? "page" : undefined}>
                  {d.title}
                </Link>
              ))}
            </nav>
          ))}
        </aside>
        {html ? (
          <article className="prose" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <article className="prose">
            <h1>Documentation</h1>
            <p>Uptime is an open-source maintenance platform for applications built with AI coding agents. Start here:</p>
            <ul>
              <li><Link href="/docs/self-hosting">Self-hosting</Link>: run Uptime with Docker Compose or Node.</li>
              <li><Link href="/docs/integrations">Integrations</Link>: what GitHub, Sentry and Vercel access is needed and why.</li>
              <li><Link href="/docs/mcp">Coding agents</Link>: connect Claude Code or Codex over MCP.</li>
              <li><Link href="/docs/security">Security</Link>: how credentials and data are protected.</li>
            </ul>
            <p>The architecture documents describe how the system works and why it was built this way.</p>
          </article>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
