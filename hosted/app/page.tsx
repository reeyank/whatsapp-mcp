import Link from 'next/link';

/** Placeholder home page; the landing page and docs come from the design phase. */
export default function Home() {
  return (
    <main className="shell">
      <div className="card">
        <div className="brand">
          <span className="brand-dot" /> WhatsApp MCP
        </div>
        <h1>Your WhatsApp, in every AI assistant</h1>
        <p className="lead">
          Link your WhatsApp once, then use it from Claude, Codex, OpenCode, Capy, or any MCP client through one secure URL.
        </p>
        <div className="row">
          <Link className="button" href="/sign-up">
            Create account
          </Link>
          <Link className="button secondary" href="/sign-in">
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}
