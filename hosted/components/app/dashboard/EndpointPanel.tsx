'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { copyText } from '../clipboard';
import { CheckIcon, CopyIcon, Ticks } from '../icons';
import { buildClaudeConnectorUrl, CLAUDE_CONNECTOR_NAME } from '../../../lib/claude-connector';

interface EndpointPanelProps {
  mcpUrl: string;
  appUrl?: string;
}

interface SnippetTab {
  id: string;
  label: string;
  heading: string;
  snippet: string;
}

function buildTabs(mcpUrl: string): SnippetTab[] {
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      heading: 'terminal',
      snippet: `claude mcp add --transport http whatsapp \\\n  ${mcpUrl}`,
    },
    {
      id: 'claude',
      label: 'Claude',
      heading: 'claude.ai · Desktop · mobile',
      snippet: `Settings → Connectors → Add custom connector\nName: ${CLAUDE_CONNECTOR_NAME}\nURL: ${mcpUrl} → Connect\nSign in and approve access in the browser.`,
    },
    {
      id: 'codex',
      label: 'Codex',
      heading: 'terminal',
      snippet: `codex mcp add whatsapp \\\n  --url ${mcpUrl}\ncodex mcp login whatsapp`,
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      heading: 'opencode.json → mcp.servers',
      snippet: `"whatsapp": {\n  "type": "remote",\n  "url": "${mcpUrl}"\n}`,
    },
    {
      id: 'capy',
      label: 'Capy',
      heading: 'Capy',
      snippet: `Settings → MCP & plugins → Add MCP server\nStreamable HTTP · OAuth · Owner: Only you\nURL: ${mcpUrl}`,
    },
  ];
}

export function EndpointPanel({ mcpUrl, appUrl }: EndpointPanelProps) {
  const tabs = buildTabs(mcpUrl);
  const claudeConnectorUrl = buildClaudeConnectorUrl(mcpUrl, { appUrl });
  const [active, setActive] = useState(tabs[0]!.id);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const timerRef = useRef<number | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  async function copy(key: string, text: string, label: string) {
    setCopyError(null);
    const ok = await copyText(text);
    if (!ok) {
      setCopyError('Could not copy to clipboard. Select the text and copy it manually.');
      setStatus('Copy failed');
      return;
    }
    setCopiedKey(key);
    setStatus(`${label} copied to clipboard`);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
  }

  function selectByOffset(index: number, focus: boolean) {
    const next = tabs[(index + tabs.length) % tabs.length]!;
    setActive(next.id);
    if (focus) tabRefs.current[next.id]?.focus();
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      selectByOffset(index + 1, true);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      selectByOffset(index - 1, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectByOffset(0, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectByOffset(tabs.length - 1, true);
    }
  }

  return (
    <section className="panel span-5" id="endpoint" aria-labelledby="ep-h">
      <div className="panel-head">
        <h3 id="ep-h">Your MCP endpoint</h3>
        <div className="end">
          <Link prefetch={false} className="btn btn-ghost btn-sm" href="/docs#clients">
            Setup guides
          </Link>
        </div>
      </div>
      <div className="panel-body">
        <label className="sr-only" htmlFor="ep">
          MCP endpoint URL
        </label>
        <div className="endpoint">
          <input id="ep" readOnly value={mcpUrl} onFocus={(event) => event.currentTarget.select()} />
          <button
            className="copy-btn"
            type="button"
            data-copied={copiedKey === 'endpoint' ? 'true' : undefined}
            aria-label={copiedKey === 'endpoint' ? 'Copied MCP endpoint' : 'Copy MCP endpoint'}
            onClick={() => void copy('endpoint', mcpUrl, 'MCP endpoint')}
          >
            {copiedKey === 'endpoint' ? <CheckIcon /> : <CopyIcon />}
            <span>{copiedKey === 'endpoint' ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
        <div className="hint-row">
          <span>
            <Ticks aria-hidden="true" /> OAuth, no key needed
          </span>
          <span>
            <Ticks aria-hidden="true" /> Streamable HTTP
          </span>
        </div>
        <div className="quick">
          <div className="tabs" role="tablist" aria-label="Client quickstart">
            {tabs.map((tab, index) => (
              <button
                key={tab.id}
                ref={(node) => {
                  tabRefs.current[tab.id] = node;
                }}
                className="tab"
                type="button"
                role="tab"
                id={`q-${tab.id}`}
                aria-controls={`qp-${tab.id}`}
                aria-selected={active === tab.id}
                tabIndex={active === tab.id ? 0 : -1}
                onClick={() => setActive(tab.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {tabs.map((tab) => (
            <div key={tab.id} role="tabpanel" id={`qp-${tab.id}`} aria-labelledby={`q-${tab.id}`} hidden={active !== tab.id}>
              {tab.id === 'claude' && claudeConnectorUrl ? (
                <div className="claude-cta">
                  <a
                    className="btn btn-primary btn-sm"
                    href={claudeConnectorUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Add ${CLAUDE_CONNECTOR_NAME} to Claude (opens in a new tab)`}
                  >
                    Add to Claude
                  </a>
                  <p className="panel-note">
                    Opens Claude with {CLAUDE_CONNECTOR_NAME} and the URL prefilled. Confirm Add/Connect and authorize access. Claude
                    cloud connectors need a public HTTPS URL.
                  </p>
                </div>
              ) : null}
              <div className="code">
                <div className="code-head">
                  <span>{tab.heading}</span>
                  <button
                    className="copy-btn"
                    type="button"
                    data-copied={copiedKey === tab.id ? 'true' : undefined}
                    aria-label={copiedKey === tab.id ? `Copied ${tab.label} snippet` : `Copy ${tab.label} snippet`}
                    onClick={() => void copy(tab.id, tab.snippet, `${tab.label} snippet`)}
                  >
                    {copiedKey === tab.id ? <CheckIcon /> : <CopyIcon />}
                    <span>{copiedKey === tab.id ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre tabIndex={0} aria-label={`${tab.label} setup example`}>
                  <code>{tab.snippet}</code>
                </pre>
              </div>
            </div>
          ))}
        </div>
        {copyError ? (
          <p className="panel-note" role="alert">
            {copyError}
          </p>
        ) : null}
        <div className="sr-only" role="status" aria-live="polite">
          {status}
        </div>
      </div>
    </section>
  );
}
