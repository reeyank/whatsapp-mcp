'use client';

import type { ConnectedClient } from '../../../lib/api';
import { clientSubtitle, formatDate, initialsFor } from '../format';

interface ClientsPanelProps {
  clients: ConnectedClient[];
  busy: string | null;
  onRequestRevoke: (client: ConnectedClient) => void;
}

function displayName(client: ConnectedClient): string {
  return client.name?.trim() || 'Unnamed client';
}

export function ClientsPanel({ clients, busy, onRequestRevoke }: ClientsPanelProps) {
  return (
    <section className="panel span-12" id="clients" aria-labelledby="clients-h">
      <div className="panel-head">
        <h3 id="clients-h">Authorized clients</h3>
        <p className="hide-xs">Each client signed in with OAuth and holds its own grant.</p>
        <div className="end">
          <span className="pill">
            <span className="dot" />
            <span>
              {clients.length} {clients.length === 1 ? 'client' : 'clients'}
            </span>
          </span>
        </div>
      </div>
      {clients.length === 0 ? (
        <div className="panel-empty">
          <div className="conn-ico" aria-hidden="true">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M7 6l-4 4 4 4M13 6l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <p>
            No clients are authorized yet. Copy your MCP endpoint into Claude, Codex, OpenCode, Capy, or another MCP client, then approve the
            request in your browser. Connected clients appear here.
          </p>
          <a className="btn btn-secondary btn-sm" href="#endpoint">
            View setup steps
          </a>
        </div>
      ) : (
        <div className="tbl-wrap" tabIndex={0} role="region" aria-label="Authorized clients table">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Scopes</th>
                <th scope="col">Authorized</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {clients.map((client) => {
                const name = displayName(client);
                const revoking = busy === `revoke:${client.consentId}`;
                return (
                  <tr key={client.consentId}>
                    <td className="strong">
                      <div className="client-cell">
                        <span className="glyph" aria-hidden="true">
                          {initialsFor(name === 'Unnamed client' ? client.clientId : name)}
                        </span>
                        <span>
                          {name}
                          <small title={client.clientId}>{clientSubtitle(client.clientId, client.uri)}</small>
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="sr-only">Scopes: {client.scopes.join(', ') || 'none'}</span>
                      <div className="scopes-cell">
                        {client.scopes.length === 0 ? (
                          <span className="tag">none</span>
                        ) : (
                          client.scopes.map((scope) => {
                            const kind = scope === 'whatsapp:read' ? ' read' : scope === 'whatsapp:send' ? ' send' : '';
                            const label = scope === 'whatsapp:read' ? 'read' : scope === 'whatsapp:send' ? 'send' : scope;
                            return (
                              <span key={scope} className={`tag${kind}`} title={scope}>
                                {label}
                              </span>
                            );
                          })
                        )}
                      </div>
                    </td>
                    <td title={`Updated ${formatDate(client.updatedAt)}`}>{formatDate(client.createdAt)}</td>
                    <td className="tbl-action">
                      <button
                        className="btn btn-danger btn-sm"
                        type="button"
                        disabled={revoking}
                        aria-label={`Revoke access for ${name}`}
                        onClick={() => onRequestRevoke(client)}
                      >
                        {revoking ? 'Revoking…' : 'Revoke'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
