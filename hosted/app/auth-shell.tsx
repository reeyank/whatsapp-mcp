import type { ReactNode } from 'react';

export function AuthShell({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <main className="shell">
      <div className="card">
        <div className="brand">
          <span className="brand-dot" /> WhatsApp MCP
        </div>
        <h1>{title}</h1>
        {lead ? <p className="lead">{lead}</p> : null}
        {children}
      </div>
    </main>
  );
}
