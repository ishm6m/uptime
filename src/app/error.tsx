"use client";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="auth">
      <div className="auth-card">
        <span className="eyebrow">Error</span>
        <h1>Something went wrong</h1>
        <p className="muted">The page could not be loaded. Nothing was changed.{error.digest ? ` Reference: ${error.digest}` : ""}</p>
        <div className="row">
          <button className="btn btn-primary" onClick={reset}>Try again</button>
          <a href="/app" className="btn btn-ghost">Dashboard</a>
        </div>
      </div>
    </div>
  );
}
