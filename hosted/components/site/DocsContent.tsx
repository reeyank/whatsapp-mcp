import Link from 'next/link';
import type { ReactNode } from 'react';
import { CodeBlock } from './CodeBlock';
import { CheckCircleIcon, InfoIcon, WarningIcon } from './Icons';
import { buildClaudeConnectorUrl, CLAUDE_CONNECTOR_NAME } from '../../lib/claude-connector';
import chrome from './SiteChrome.module.css';
import ui from './SiteUi.module.css';
import s from './Docs.module.css';

export interface DocsContentProps {
  appName: string;
  appUrl: string;
  mcpUrl: string;
  repoUrl: string;
  repoLabel: string;
}

function ScrollTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.tableWrap} tabIndex={0} role="region" aria-label={label}>
      <table>{children}</table>
    </div>
  );
}

function SectionTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} data-section-title="true" className={s.hAnchor}>
      <a className={s.anchor} href={`#${id}`} aria-label="Link to this section">
        #
      </a>
      {children}
    </h2>
  );
}

function SubHeading({
  id,
  children,
  as = 'h3',
  className,
}: {
  id: string;
  children: ReactNode;
  as?: 'h2' | 'h3';
  className?: string;
}) {
  const Tag = as;
  return (
    <Tag id={id} className={[s.hAnchor, className].filter(Boolean).join(' ')}>
      <a className={s.anchor} href={`#${id}`} aria-label="Link to this section">
        #
      </a>
      {children}
    </Tag>
  );
}

function ToolCard({
  id,
  name,
  tags,
  children,
}: {
  id: string;
  name: string;
  tags: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className={s.toolCard} id={id} data-toc-card="true" data-toc-label={name.replace('whatsapp_', '')}>
      <header className={s.toolHeader}>
        <h3>{name}</h3>
        <div className={s.toolTags}>{tags}</div>
      </header>
      <div className={s.toolBody}>{children}</div>
    </article>
  );
}

const readTag = <span className={`${ui.tag} ${ui.tagRead}`}>whatsapp:read</span>;
const sendTag = <span className={`${ui.tag} ${ui.tagSend}`}>whatsapp:send</span>;

export function DocsContent({ appName, appUrl, mcpUrl, repoUrl, repoLabel }: DocsContentProps) {
  const discoveryBase = appUrl || mcpUrl.replace(/\/mcp$/, '');
  const claudeConnectorUrl = buildClaudeConnectorUrl(mcpUrl, { appUrl });

  return (
    <>
      {/* OVERVIEW */}
      <section id="overview" data-doc-section="true" aria-labelledby="overview-h">
        <p className={s.crumb}>Get started</p>
        <h1 id="overview-h">Overview</h1>
        <p className={s.lead}>
          {appName} is a hosted{' '}
          <a href="https://modelcontextprotocol.io" target="_blank" rel="noreferrer noopener">
            Model Context Protocol
          </a>{' '}
          server for your personal WhatsApp. Link your account once, and any MCP client you authorize can search your chats, read
          messages and attachments, and, if you allow it, send messages as you.
        </p>

        <div className={s.flow} aria-label="How a request flows">
          <div className={s.node}>
            <b>Your MCP client</b>Claude, Codex, OpenCode, Capy, or any client with remote MCP + OAuth.
          </div>
          <div className={s.arr} aria-hidden="true">
            <span>→</span>OAuth&nbsp;token
          </div>
          <div className={`${s.node} ${s.nodeHl}`}>
            <b>{mcpUrl}</b>Checks the token, its scopes, and whose account it belongs to.
          </div>
          <div className={s.arr} aria-hidden="true">
            <span>→</span>your&nbsp;session
          </div>
          <div className={s.node}>
            <b>Your linked device</b>A WhatsApp Web session that is yours alone, with its own message index.
          </div>
        </div>

        <SubHeading id="overview-what" as="h2" className={s.subhead}>
          What you get
        </SubHeading>
        <ul>
          <li>
            <strong>Eleven tools</strong> covering connection status, chats, contacts, messages, full-text search, attachments, and
            sending. See the <a href="#tools">tools reference</a>.
          </li>
          <li>
            <strong>OAuth sign-in for every client.</strong> No API keys to generate or paste. Each client gets its own grant you can
            revoke.
          </li>
          <li>
            <strong>Always-on session.</strong> The server keeps your linked device connected and indexes new messages as they arrive,
            so your assistant sees today&apos;s messages, not last week&apos;s export.
          </li>
          <li>
            <strong>Read-only by default.</strong> Sending stays off until you enable it in the dashboard and grant{' '}
            <code>whatsapp:send</code> to a client.
          </li>
        </ul>

        <SubHeading id="overview-need" as="h2" className={s.subhead}>
          What you need
        </SubHeading>
        <ul>
          <li>A WhatsApp account on a phone you can scan a QR code with. WhatsApp allows up to four linked devices; this uses one.</li>
          <li>
            A client that supports remote MCP servers over Streamable HTTP with OAuth (all the clients in{' '}
            <a href="#clients">Connect clients</a> do), or a stdio-only client plus an HTTP-to-stdio bridge.
          </li>
        </ul>
        <div className={`${ui.callout} ${ui.calloutWarn}`}>
          <WarningIcon />
          <p>
            <strong>Unofficial integration.</strong> This connects through Baileys, an unofficial WhatsApp Web client, not Meta&apos;s
            Business Platform. WhatsApp may restrict accounts that automate messaging. Read <a href="#limitations">Limitations</a>{' '}
            before linking a number you depend on.
          </p>
        </div>
      </section>

      {/* QUICKSTART */}
      <section id="quickstart" data-doc-section="true" aria-labelledby="quickstart-h">
        <p className={s.crumb}>Get started</p>
        <SectionTitle id="quickstart-h">Quickstart</SectionTitle>
        <p className={s.lead}>From zero to your first tool call in about two minutes.</p>
        <ol className={s.stepsList}>
          <li>
            <h3>Create an account</h3>
            <p>
              Go to <Link href="/sign-up">Sign up</Link> and create an account with email and password (account auth is
              email/password only). You land on the dashboard right away unless the operator requires email verification, in which
              case click the verification link sent to your inbox first. Forgot your password? Use{' '}
              <Link href="/forgot-password">Forgot password?</Link> on the sign-in page; a reset signs out every session and connected
              client.
            </p>
          </li>
          <li>
            <h3>Link WhatsApp</h3>
            <p>
              In the dashboard, choose <strong>Link WhatsApp</strong>. A QR code appears; choose <strong>New QR code</strong> if it
              expires. On your phone:
            </p>
            <ul>
              <li>
                <strong>iPhone:</strong> WhatsApp → Settings → Linked devices → Link a device.
              </li>
              <li>
                <strong>Android:</strong> WhatsApp → ⋮ → Linked devices → Link a device.
              </li>
            </ul>
            <p>
              Scan the code. The status changes to <strong>Connected</strong> and history sync starts; large accounts take a few
              minutes to finish indexing. Can&apos;t scan? Enter your phone number with country code and choose{' '}
              <strong>Use a phone code</strong>, then type the 8-character code on your phone under Linked devices → Link with phone
              number.
            </p>
          </li>
          <li>
            <h3>Connect your MCP client</h3>
            <p>
              Copy your endpoint from the dashboard. It is the same for every account; the OAuth token decides whose WhatsApp you
              reach.
            </p>
            <CodeBlock className={s.block} title="MCP endpoint" code={mcpUrl} />
            <p>
              Add it to your client (for example <code>claude mcp add --transport http --scope user whatsapp &lt;url&gt;</code>), then
              authenticate. Your browser opens a consent screen; review the scopes and choose <strong>Allow</strong>. Per-client
              steps are in <a href="#clients">Connect clients</a>.
            </p>
          </li>
          <li>
            <h3>Try it</h3>
            <p>Ask your assistant something only your WhatsApp knows:</p>
            <ul>
              <li>
                &ldquo;Is my WhatsApp connected?&rdquo; → <code>whatsapp_get_status</code>
              </li>
              <li>
                &ldquo;What did the family group talk about this week?&rdquo; → <code>whatsapp_list_chats</code>,{' '}
                <code>whatsapp_list_messages</code>
              </li>
              <li>
                &ldquo;Find the message where someone sent the wifi password.&rdquo; → <code>whatsapp_search_messages</code>
              </li>
            </ul>
          </li>
        </ol>
        <div className={`${ui.callout} ${ui.calloutOk}`}>
          <CheckCircleIcon />
          <p>
            <strong>Want sending?</strong> Turn on <strong>Allow sending</strong> under Dashboard → Permissions, then make sure the
            client&apos;s grant includes <code>whatsapp:send</code> (re-authenticate and leave it ticked if you unticked it earlier).
            See <a href="#security-permissions">Read-only &amp; sending</a>.
          </p>
        </div>
      </section>

      {/* CLIENTS */}
      <section id="clients" data-doc-section="true" aria-labelledby="clients-h">
        <p className={s.crumb}>Connect clients</p>
        <SectionTitle id="clients-h">Connect clients</SectionTitle>
        <p className={s.lead}>
          Every client connects to the same Streamable HTTP endpoint and signs in with OAuth. No API keys, no headers to set.
        </p>
        <ScrollTable label="Client connection overview">
          <thead>
            <tr>
              <th>Client</th>
              <th>Where you add it</th>
              <th>Sign-in</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <a href="#client-claude-code">Claude Code</a>
              </td>
              <td>
                <code>claude mcp add</code>
              </td>
              <td>
                <code>/mcp</code> → Authenticate
              </td>
            </tr>
            <tr>
              <td>
                <a href="#client-claude">Claude (web, desktop, mobile)</a>
              </td>
              <td>Settings → Connectors</td>
              <td>Connect button</td>
            </tr>
            <tr>
              <td>
                <a href="#client-codex">Codex</a>
              </td>
              <td>
                <code>codex mcp add</code>
              </td>
              <td>
                <code>codex mcp login</code>
              </td>
            </tr>
            <tr>
              <td>
                <a href="#client-opencode">OpenCode</a>
              </td>
              <td>
                <code>opencode.json</code>
              </td>
              <td>
                OAuth on connect / <code>opencode mcp auth</code>
              </td>
            </tr>
            <tr>
              <td>
                <a href="#client-capy">Capy</a>
              </td>
              <td>Settings → MCP &amp; plugins</td>
              <td>OAuth → Connect</td>
            </tr>
          </tbody>
        </ScrollTable>

        <SubHeading id="client-claude-code">Claude Code</SubHeading>
        <p>Add the server at user scope so it is available in every project:</p>
        <CodeBlock
          className={s.block}
          title="terminal"
          code={`claude mcp add --transport http --scope user whatsapp ${mcpUrl}`}
        />
        <p>
          Start Claude Code, run <code>/mcp</code>, select <strong>whatsapp</strong>, and choose <strong>Authenticate</strong>. Claude
          Code opens your browser to sign in and approve, then stores and refreshes the token itself. To share the server with a team
          repo, commit a <code>.mcp.json</code>; each teammate still signs in with their own account:
        </p>
        <CodeBlock
          className={s.block}
          title=".mcp.json"
          code={`{
  "mcpServers": {
    "whatsapp": {
      "type": "http",
      "url": "${mcpUrl}"
    }
  }
}`}
        />
        <div className={`${ui.callout}`}>
          <InfoIcon />
          <p>
            CLI flags change between Claude Code releases. If your version rejects the command, run <code>claude mcp add --help</code>{' '}
            or add the URL from the client&apos;s MCP UI; the server only needs the HTTPS endpoint and standard OAuth discovery.
          </p>
        </div>

        <SubHeading id="client-claude">Claude &amp; Claude Desktop</SubHeading>
        <p>
          On claude.ai, Claude Desktop, and the mobile apps, add it as a custom connector. Connectors live in your Claude account, so
          adding it once makes it available on every device.
        </p>
        {claudeConnectorUrl ? (
          <div className={s.claudeCta}>
            <a
              className={`${chrome.btn} ${chrome.btnPrimary} ${s.docsBtn}`}
              href={claudeConnectorUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Add ${CLAUDE_CONNECTOR_NAME} to Claude (opens in a new tab)`}
            >
              Add to Claude
            </a>
            <p>
              Opens Claude with <strong>{CLAUDE_CONNECTOR_NAME}</strong> and <code>{mcpUrl}</code> prefilled in the Add custom
              connector dialog. You still confirm <strong>Add</strong>/<strong>Connect</strong> and authorize access. Claude cloud
              connectors require a public HTTPS URL.
            </p>
          </div>
        ) : null}
        <p>
          <strong>Or add it manually:</strong>
        </p>
        <ol>
          <li>
            Open <strong>Settings → Connectors</strong> and choose <strong>Add custom connector</strong>. On Team and Enterprise plans
            an owner adds it under Organization settings first.
          </li>
          <li>
            Name it <strong>{CLAUDE_CONNECTOR_NAME}</strong> and paste <code>{mcpUrl}</code> as the URL. Leave the OAuth client fields
            empty; Claude registers itself.
          </li>
          <li>
            Choose <strong>Connect</strong>, sign in, and approve the scopes.
          </li>
          <li>
            In a conversation, enable it from the <strong>+</strong> menu → Connectors.
          </li>
        </ol>
        <div className={`${ui.callout}`}>
          <InfoIcon />
          <p>
            Connectors run from Anthropic&apos;s cloud, not your computer. That is fine for the hosted service. If you{' '}
            <a href="#self-hosting">self-host</a>, the server needs a public HTTPS URL for this route. Plan availability and menu labels
            vary by Claude release; on Team plans each person connects with their own account so each reaches only their own WhatsApp.
          </p>
        </div>

        <SubHeading id="client-codex">Codex</SubHeading>
        <p>
          The Codex CLI, IDE extension, and desktop app share <code>~/.codex/config.toml</code>.
        </p>
        <CodeBlock
          className={s.block}
          title="terminal"
          code={`codex mcp add whatsapp --url ${mcpUrl}\ncodex mcp login whatsapp`}
        />
        <p>
          That writes the entry below; <code>codex mcp login</code> runs the browser sign-in and keeps the token in Codex&apos;s
          credential store. To keep Codex read-only even when sending is on, list the send tools under <code>disabled_tools</code>:
        </p>
        <CodeBlock
          className={s.block}
          title="~/.codex/config.toml"
          code={`[mcp_servers.whatsapp]\nurl = "${mcpUrl}"\n# optional\ndisabled_tools = ["whatsapp_send_text", "whatsapp_send_media"]`}
        />
        <div className={`${ui.callout}`}>
          <InfoIcon />
          <p>
            Remote OAuth commands depend on your Codex version. If <code>codex mcp login</code> is not recognized, add the URL, start
            a session, and follow the sign-in prompt, or check <code>codex mcp --help</code> for the current subcommand.
          </p>
        </div>

        <SubHeading id="client-opencode">OpenCode</SubHeading>
        <p>
          Add a remote server to <code>opencode.json</code> in your project, or <code>~/.config/opencode/opencode.json</code> for all
          projects. OpenCode discovers OAuth automatically for remote servers.
        </p>
        <CodeBlock
          className={s.block}
          title="opencode.json"
          code={`{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "whatsapp": {
        "type": "remote",
        "url": "${mcpUrl}"
      }
    }
  }
}`}
        />
        <CodeBlock className={s.block} title="terminal" code={`opencode mcp auth whatsapp`} />
        <p>
          Check the connection with <code>/mcps</code> in the TUI. Older releases put servers directly under <code>mcp</code>; both
          shapes have existed. If <code>opencode mcp auth</code> is not available in your release, start OpenCode and approve the OAuth
          prompt when the server connects.
        </p>

        <SubHeading id="client-capy">Capy</SubHeading>
        <p>
          In Capy, open <strong>Settings → MCP &amp; plugins</strong> and add an <strong>MCP server</strong>:
        </p>
        <ScrollTable label="Capy MCP server fields">
          <thead>
            <tr>
              <th>Field</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Transport</td>
              <td>Streamable HTTP</td>
            </tr>
            <tr>
              <td>URL</td>
              <td>
                <code>{mcpUrl}</code>
              </td>
            </tr>
            <tr>
              <td>Key</td>
              <td>
                <code>whatsapp</code> (tools appear as <code>whatsapp__whatsapp_send_text</code>)
              </td>
            </tr>
            <tr>
              <td>Authentication</td>
              <td>OAuth. Choose Connect and approve in the browser.</td>
            </tr>
            <tr>
              <td>Owner</td>
              <td>
                <strong>Only you</strong>. An organization-owned server would give every member access to your WhatsApp.
              </td>
            </tr>
          </tbody>
        </ScrollTable>
        <p>
          Choose <strong>Test</strong>; <em>Connected</em> means Capy listed the tools. Because the endpoint is public, it works from
          cloud and device threads alike. Remote OAuth availability depends on your Capy version; if it is not offered for remote MCP
          servers yet, use an HTTP-to-stdio bridge or check Capy&apos;s MCP integration docs.
        </p>

        <SubHeading id="client-other">Other MCP clients</SubHeading>
        <p>Any client that implements the MCP authorization spec can connect. What it needs:</p>
        <ScrollTable label="Generic MCP client requirements">
          <thead>
            <tr>
              <th>What</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Endpoint</td>
              <td>
                <code>{mcpUrl}</code> (Streamable HTTP, stateless)
              </td>
            </tr>
            <tr>
              <td>Protected resource metadata</td>
              <td>
                <code>{discoveryBase}/.well-known/oauth-protected-resource</code> (also served under <code>/mcp</code>)
              </td>
            </tr>
            <tr>
              <td>Authorization server metadata</td>
              <td>
                <code>{discoveryBase}/.well-known/oauth-authorization-server</code>
              </td>
            </tr>
            <tr>
              <td>Client registration</td>
              <td>Client ID Metadata Documents, or Dynamic Client Registration as a fallback when enabled</td>
            </tr>
            <tr>
              <td>Grant</td>
              <td>
                Authorization code with PKCE (S256) and the resource parameter <code>{mcpUrl}</code>; refresh tokens issued
              </td>
            </tr>
          </tbody>
        </ScrollTable>
        <p>
          An unauthenticated request returns <code>401</code> with a <code>WWW-Authenticate</code> header pointing at the resource
          metadata, which is how compliant clients start the flow on their own. Clients that only launch local commands (stdio) need a
          stdio-to-HTTP bridge such as <code>mcp-remote</code>.
        </p>

        <SubHeading id="client-troubleshooting">Troubleshooting</SubHeading>
        <ScrollTable label="Troubleshooting">
          <thead>
            <tr>
              <th>Symptom</th>
              <th>Fix</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Client says &ldquo;auth required&rdquo; or 401</td>
              <td>
                Run the client&apos;s sign-in again (<code>/mcp</code>, <code>codex mcp login</code>, <code>opencode mcp auth</code>).
                Check the grant was not revoked in Dashboard → Clients. A revoked client&apos;s existing access token can keep working
                until it expires (15 minutes by default).
              </td>
            </tr>
            <tr>
              <td>
                Tool calls fail with <code>not_paired</code> or <code>not_connected</code>
              </td>
              <td>
                WhatsApp is not linked, or history sync is still running. Open the dashboard and link it, or wait a moment after
                pairing. <code>whatsapp_start_pairing</code> can start linking from the client too.
              </td>
            </tr>
            <tr>
              <td>No send tools</td>
              <td>
                Sending is off, or this client&apos;s grant lacks <code>whatsapp:send</code>. Turn on <strong>Allow sending</strong>{' '}
                in Dashboard → Permissions, then re-authenticate the client and leave <code>whatsapp:send</code> ticked.
              </td>
            </tr>
            <tr>
              <td>Connector cannot reach the server</td>
              <td>
                Claude&apos;s cloud connectors and other remote clients need a public HTTPS URL. Check the domain resolves and{' '}
                <code>/healthz</code> answers over HTTPS.
              </td>
            </tr>
            <tr>
              <td>QR code expired</td>
              <td>
                Choose <strong>New QR code</strong> in the dashboard, or use the phone-code option. Pairing attempts are rate-limited.
              </td>
            </tr>
          </tbody>
        </ScrollTable>
      </section>

      {/* SECURITY */}
      <section id="security" data-doc-section="true" aria-labelledby="security-h">
        <p className={s.crumb}>Security</p>
        <SectionTitle id="security-h">Authentication &amp; security</SectionTitle>
        <p className={s.lead}>Who can sign in, what each client can do, how accounts are kept apart, and what is stored.</p>

        <SubHeading id="security-oauth">OAuth &amp; scopes</SubHeading>
        <p>
          Accounts and sessions are managed by{' '}
          <a href="https://www.better-auth.com" target="_blank" rel="noreferrer noopener">
            Better Auth
          </a>
          . The same service is the OAuth 2.1 authorization server for MCP clients: clients use the authorization code flow with PKCE
          (S256), receive short-lived JWT access tokens bound to this server&apos;s <code>/mcp</code> resource, and refresh them in
          the background. Client identity uses Client ID Metadata Documents, with Dynamic Client Registration as a fallback (on by
          default; <code>HOSTED_DCR_ENABLED</code>). Access tokens last 15 minutes by default (
          <code>HOSTED_ACCESS_TOKEN_TTL_SECONDS</code>).
        </p>
        <ScrollTable label="OAuth scopes">
          <thead>
            <tr>
              <th>Scope</th>
              <th>Grants</th>
              <th>Tools</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>whatsapp:read</code>
              </td>
              <td>
                Required for <code>/mcp</code>. Read chats, contacts, messages, and attachments; check status; start pairing or unlink
                the linked device.
              </td>
              <td>
                get_status, start_pairing, logout, list_chats, search_contacts, list_messages, search_messages, get_message,
                download_media
              </td>
            </tr>
            <tr>
              <td>
                <code>whatsapp:send</code>
              </td>
              <td>
                Send text and media as you. Requires <strong>Allow sending</strong> to be enabled on your account.
              </td>
              <td>send_text, send_media</td>
            </tr>
          </tbody>
        </ScrollTable>
        <div className={`${ui.callout} ${ui.calloutWarn}`}>
          <WarningIcon />
          <p>
            <strong>There is no separate admin scope.</strong> <code>whatsapp_start_pairing</code> and <code>whatsapp_logout</code> are
            exposed to every authorized client with <code>whatsapp:read</code>. Only approve clients you trust, and revoke grants you no
            longer use.
          </p>
        </div>
        <p>
          Send tools the token is not scoped for, or that are disabled on your account, are not listed to that client at all, so
          assistants don&apos;t try to call them.
        </p>

        <SubHeading id="security-consent">Consent &amp; revocation</SubHeading>
        <p>
          The first time a client connects, you see a consent screen naming the client, where it will redirect, and each scope it
          asked for. You can untick <code>whatsapp:send</code> before allowing, which keeps that client read-only even if you enable
          sending later. Every grant is listed under <strong>Dashboard → Clients</strong> with its scopes and timestamps.{' '}
          <strong>Revoke</strong> deletes the consent and that client&apos;s refresh and opaque tokens for your user, so it has to sign
          in again. Already-issued JWT access tokens remain valid until they expire: 15 minutes by default.
        </p>

        <SubHeading id="security-isolation">Account isolation</SubHeading>
        <ul>
          <li>
            Each account has its own directory under <code>users/&lt;userId&gt;/</code> with its encrypted WhatsApp credentials,
            encrypted message store, per-account data key, and socket. Nothing is shared between accounts. A random data key per
            account is wrapped with AES-256-GCM under the operator&apos;s master key (<code>HOSTED_DATA_ENCRYPTION_KEY</code>), which
            stays in the environment/secret store outside the volume.
          </li>
          <li>
            The MCP endpoint resolves the account from the token&apos;s subject on every request. No tool or route accepts another
            user id, so one user cannot address another user&apos;s data.
          </li>
          <li>Sessions start lazily when needed and are removed when you unlink. At boot, users with saved credentials reconnect.</li>
          <li>
            Per-account limits protect the service and your number: MCP requests 120/minute, sends 10/minute and 200/day, pairing
            attempts 10/hour, and 200 active sessions per process. URL media is fetched only from public addresses; requests are
            re-checked on redirects and capped in size and time.
          </li>
        </ul>

        <SubHeading id="security-permissions">Read-only &amp; sending</SubHeading>
        <p>
          New accounts are <strong>read-only</strong>: <code>whatsapp_send_text</code> and <code>whatsapp_send_media</code> are hidden
          from every client. Sending works only when two things are true together: <strong>Allow sending</strong> is on in Dashboard →
          Permissions, and the client&apos;s OAuth grant includes <code>whatsapp:send</code>. To enable it:
        </p>
        <ol>
          <li>Turn on <strong>Allow sending</strong> in Dashboard → Permissions and confirm the warning.</li>
          <li>
            Make sure each client you want to send from has <code>whatsapp:send</code> in its grant. The consent screen includes it by
            default; if you unticked it, or the client never requested it, re-authenticate and leave it ticked.
          </li>
        </ol>
        <p>
          Turning sending off again hides the send tools from all clients at once, regardless of their scopes. Sends are also
          rate-limited (10/minute and 200/day by default). Most clients ask you to approve each tool call; keep that on for send
          tools.
        </p>

        <SubHeading id="security-data">Data &amp; privacy</SubHeading>
        <ScrollTable label="Data stored and how it is removed">
          <thead>
            <tr>
              <th>Data</th>
              <th>Why</th>
              <th>How it is removed</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Account (email, name)</td>
              <td>Sign-in and account identity</td>
              <td>
                Held while your account exists. Dashboard → Delete account erases the account, sign-in records, sessions, OAuth
                consents and tokens, and your WhatsApp data. Password-reset and verification links are single-use and expire after 1
                hour.
              </td>
            </tr>
            <tr>
              <td>WhatsApp session keys (encrypted at rest)</td>
              <td>Stay linked without re-scanning</td>
              <td>
                Stored as AES-256-GCM ciphertext entries under <code>users/&lt;id&gt;/auth/</code> (<code>creds.enc</code> and opaque
                key entries), not plaintext JSON. Dashboard → Unlink or <code>whatsapp_logout</code> deletes your user directory;
                WhatsApp can also end the session.
              </td>
            </tr>
            <tr>
              <td>Chats, contacts, messages, media metadata, raw payloads (encrypted store)</td>
              <td>Search, listing, and context tools</td>
              <td>
                Encrypted at rest with your per-account data key (AES-256-GCM; no plaintext content in the database, WAL, SHM, or
                temp files; keyed hashes back search). Bounded retention removes messages older than 30 days and keeps at most 10,000
                stored messages per account by default, deleting expired/over-cap rows and their search-index entries during startup,
                periodic sweeps, and writes. Dashboard → Unlink or <code>whatsapp_logout</code> deletes the whole user directory,
                including its wrapped key file.
              </td>
            </tr>
            <tr>
              <td>Downloaded media</td>
              <td>Return attachments to your assistant</td>
              <td>Returned inline in the tool result; the hosted server does not save downloads to disk or return server paths.</td>
            </tr>
            <tr>
              <td>OAuth consents and client tokens</td>
              <td>Authorize each MCP client</td>
              <td>
                Revoke a client in Dashboard → Clients. Outstanding access tokens expire within the access-token TTL (15 minutes by
                default).
              </td>
            </tr>
          </tbody>
        </ScrollTable>
        <p>
          <strong>What encryption covers.</strong> The app encrypts per-account WhatsApp credentials and the message store at rest
          using envelope encryption: each account has a random data key wrapped with AES-256-GCM under the operator&apos;s{' '}
          <code>HOSTED_DATA_ENCRYPTION_KEY</code> (stored only in <code>hosted/.env</code>/the deployment secret store, never in the
          volume or repo; master-key backups are the operator&apos;s responsibility and losing the key makes encrypted data
          unrecoverable). The running server unwraps that key in memory to decrypt messages and answer tool calls, and an operator
          who holds the master key and volume can decrypt data; this is not client-to-server end-to-end encryption. Metadata outside
          encryption is limited to account ids, wrapped-key metadata/schema versions, message timestamps, row counts, and keyed HMAC
          blind indexes/search token hashes (which reveal equality/frequency patterns, not plaintext). Backups of <code>userdata</code>{' '}
          contain ciphertext and are useless without the master key.
        </p>
        <p>
          The only email the service sends is for account security: a password-reset link from <strong>Forgot password</strong>, and
          a verification link when the operator has enabled email verification. With email delivery configured (Nightmail or SMTP),
          reset links are single-use and expire after 1 hour; resetting your password signs out every session and revokes connected
          MCP clients, so each client must re-authorize. Without an email provider configured, a production deployment returns{' '}
          <code>503 email_unavailable</code> for these requests instead of sending mail (local development logs the link). Sign-up
          signs you in immediately unless the operator set{' '}
          <code>HOSTED_REQUIRE_EMAIL_VERIFICATION=true</code>, in which case you must click the emailed verification link before
          signing in.
        </p>
        <div className={`${ui.callout}`}>
          <InfoIcon />
          <p>
            <strong>About end-to-end encryption.</strong> WhatsApp messages are end-to-end encrypted to each of your devices. On the
            hosted service, one of those devices is the server, so it decrypts and indexes the messages it stores for you. The app adds
            application-level encryption at rest: per-account data keys (wrapped with AES-256-GCM under{' '}
            <code>HOSTED_DATA_ENCRYPTION_KEY</code>) encrypt message stores and WhatsApp session credentials, and bounded retention
            removes old messages and their search-index entries. That protects the volume and backups at rest from someone without the
            master key, but the running server decrypts data in memory to answer tool calls and there is no client-to-server
            end-to-end encryption claim; treat the host/operator with the master key as able to read what it stores. Better Auth
            protects its OAuth signing keys using <code>BETTER_AUTH_SECRET</code>. Message content is used only to answer your tool
            calls. If you need no third party to hold that ability, <a href="#self-hosting">self-host</a>.
          </p>
        </div>
      </section>

      {/* TOOLS */}
      <section id="tools" data-doc-section="true" aria-labelledby="tools-h">
        <p className={s.crumb}>Reference</p>
        <SectionTitle id="tools-h">Tools reference</SectionTitle>
        <p className={s.lead}>All eleven tools, their inputs, and what they return. Schemas are identical in every client.</p>

        <SubHeading id="tools-conventions">Conventions &amp; errors</SubHeading>
        <ul>
          <li>
            <strong>IDs</strong> are WhatsApp JIDs: <code>15551234567@s.whatsapp.net</code> for people, <code>…@g.us</code> for
            groups. Send tools also accept bare digits with a country code as a phone JID.
          </li>
          <li>
            <strong>Times</strong> are ISO-8601 strings. Nullable fields are always present as <code>null</code>.
          </li>
          <li>
            <strong>Pagination:</strong> list and search tools return <code>nextCursor</code>; pass it back as <code>cursor</code> for
            the next page. Cursors belong to the tool and query that issued them.
          </li>
          <li>
            <strong>Results</strong> come back as <code>structuredContent</code> plus the same JSON as text. Some tools append an image
            block: the pairing QR from <code>whatsapp_start_pairing</code>, and common image types up to 5 MiB from{' '}
            <code>whatsapp_download_media</code>.
          </li>
          <li>
            <strong>Errors</strong> are tool results with <code>isError: true</code> and text <code>&lt;code&gt;: &lt;message&gt;</code>.
            Codes: <code>not_connected</code>, <code>not_paired</code>, <code>already_paired</code>, <code>not_found</code>,{' '}
            <code>media_unavailable</code>, <code>rate_limited</code>, <code>invalid_argument</code>, <code>invalid_cursor</code>,{' '}
            <code>blocked_url</code>, <code>too_large</code>, <code>fetch_failed</code>, <code>unsupported</code>,{' '}
            <code>internal</code>.
          </li>
          <li>
            <strong>Exposure:</strong> send tools are hidden from <code>tools/list</code> unless sending is enabled and the token has{' '}
            <code>whatsapp:send</code>. Calling a send tool on a read-only server returns a JSON-RPC &ldquo;tool not found&rdquo;
            error. Pairing and logout tools require only <code>whatsapp:read</code>.
          </li>
          <li>
            <strong>Media caps:</strong> the hosted stack caps media sends at 8 MiB by default (<code>HOSTED_MEDIA_MAX_BYTES</code>);
            the standalone single-user server defaults to 16 MiB (<code>WHATSAPP_MCP_MEDIA_MAX_BYTES</code>). URL sources are fetched
            by the server from public addresses only (no private, loopback, or metadata ranges, re-checked on each redirect) within 30
            seconds.
          </li>
        </ul>

        <ToolCard
          id="tool-get-status"
          name="whatsapp_get_status"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>Connection state of your linked device and which account it is. Takes no input.</p>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ status }'}</code> where <code>status.state</code> is <code>disconnected</code>,{' '}
            <code>connecting</code>, <code>awaiting_pairing</code>, <code>connected</code>, or <code>logged_out</code>, plus{' '}
            <code>transport</code>, <code>account {'{ id, name }'}</code>, <code>pairing</code>, <code>lastError</code>, and{' '}
            <code>since</code>.
          </p>
          <CodeBlock
            className={s.block}
            title="result"
            code={`{
  "status": {
    "state": "connected",
    "transport": "baileys",
    "account": { "id": "15551234567@s.whatsapp.net", "name": "Maya" },
    "pairing": null,
    "lastError": null,
    "since": "2026-12-18T09:12:44Z"
  }
}`}
          />
        </ToolCard>

        <ToolCard
          id="tool-start-pairing"
          name="whatsapp_start_pairing"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>available to authorized clients</span>
            </>
          }
        >
          <p>
            Starts linking and returns a challenge to complete on your phone. Use it to re-link from a client without opening the
            dashboard. Waits up to 20 seconds for WhatsApp to issue the challenge. Pairing attempts are rate-limited (10/hour by
            default on the hosted stack).
          </p>
          <ScrollTable label="whatsapp_start_pairing inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>method</code>
                </td>
                <td>
                  <code>&quot;qr&quot; | &quot;phone_code&quot;</code>
                </td>
                <td>
                  Default <code>qr</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>phoneNumber</code>
                </td>
                <td>string</td>
                <td>
                  Digits with country code, no <code>+</code>. Required for <code>phone_code</code>.
                </td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ status, challenge }'}</code>. <code>challenge</code> is{' '}
            <code>{'{ method: "qr", qr, expiresAt }'}</code> (followed by a PNG image block of the code) or{' '}
            <code>{'{ method: "phone_code", code, expiresAt }'}</code>, and <code>null</code> when already connected.
          </p>
        </ToolCard>

        <ToolCard
          id="tool-logout"
          name="whatsapp_logout"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>destructive</span>
            </>
          }
        >
          <p>
            Unlinks the device and deletes your stored WhatsApp session data on the hosted server (credentials, message index, and
            media), so you must re-pair afterwards. The dashboard&apos;s Unlink button also turns sending off; removing the device
            from your phone under Linked devices ends the link too.
          </p>
          <ScrollTable label="whatsapp_logout inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>confirm</code>
                </td>
                <td>
                  <code>true</code>
                </td>
                <td>Required. Any other value is rejected.</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ status }'}</code> with <code>state: &quot;logged_out&quot;</code>.
          </p>
          <div className={`${ui.callout} ${ui.calloutWarn}`}>
            <WarningIcon />
            <p>
              Available to any client with <code>whatsapp:read</code>. On the standalone single-user server, logout deletes only the
              session credentials and keeps stored messages and media on disk.
            </p>
          </div>
        </ToolCard>

        <ToolCard
          id="tool-list-chats"
          name="whatsapp_list_chats"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>
            Chats ordered pinned first, then by most recent message. Status updates are hidden unless you ask for{' '}
            <code>kind: &quot;broadcast&quot;</code>.
          </p>
          <ScrollTable label="whatsapp_list_chats inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>query</code>
                </td>
                <td>string?</td>
                <td>Matches chat name, JID, and contact names</td>
              </tr>
              <tr>
                <td>
                  <code>kind</code>
                </td>
                <td>
                  <code>direct | group | broadcast | newsletter</code>
                </td>
                <td>Optional filter</td>
              </tr>
              <tr>
                <td>
                  <code>unreadOnly</code>
                </td>
                <td>boolean</td>
                <td>
                  Default <code>false</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>includeArchived</code>
                </td>
                <td>boolean</td>
                <td>
                  Default <code>false</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>limit</code>
                </td>
                <td>integer</td>
                <td>Default 20, max 100</td>
              </tr>
              <tr>
                <td>
                  <code>cursor</code>
                </td>
                <td>string?</td>
                <td>From the previous page</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ chats: Chat[], nextCursor }'}</code>. Each chat has <code>id</code>, <code>kind</code>,{' '}
            <code>name</code>, <code>unreadCount</code>, <code>lastMessageAt</code>, <code>archived</code>, <code>pinned</code>,{' '}
            <code>mutedUntil</code>.
          </p>
        </ToolCard>

        <ToolCard
          id="tool-search-contacts"
          name="whatsapp_search_contacts"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>
            Finds people by address-book name, the name they set themselves, or phone digits (three or more, any formatting). Each
            person appears once.
          </p>
          <ScrollTable label="whatsapp_search_contacts inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>query</code>
                </td>
                <td>string</td>
                <td>Required</td>
              </tr>
              <tr>
                <td>
                  <code>limit</code>
                </td>
                <td>integer</td>
                <td>Default 10, max 50</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ contacts: Contact[] }'}</code> with <code>id</code>, <code>phoneJid</code>,{' '}
            <code>lid</code>, <code>name</code>, <code>pushName</code>, <code>isBusiness</code>.
          </p>
        </ToolCard>

        <ToolCard
          id="tool-list-messages"
          name="whatsapp_list_messages"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>
            Messages in one chat, newest first. Page backwards with <code>nextCursor</code>.
          </p>
          <ScrollTable label="whatsapp_list_messages inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>chatId</code>
                </td>
                <td>string</td>
                <td>Required JID</td>
              </tr>
              <tr>
                <td>
                  <code>before</code> / <code>after</code>
                </td>
                <td>ISO time?</td>
                <td>Exclusive bounds</td>
              </tr>
              <tr>
                <td>
                  <code>limit</code>
                </td>
                <td>integer</td>
                <td>Default 50, max 200</td>
              </tr>
              <tr>
                <td>
                  <code>cursor</code>
                </td>
                <td>string?</td>
                <td>From the previous page</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ messages: Message[], nextCursor }'}</code>. A message has <code>id</code>,{' '}
            <code>chatId</code>, <code>senderId</code>, <code>senderName</code>, <code>fromMe</code>, <code>timestamp</code>,{' '}
            <code>kind</code>, <code>text</code>, <code>media</code>, <code>quotedMessageId</code>, <code>status</code>,{' '}
            <code>editedAt</code>, <code>deleted</code>.
          </p>
        </ToolCard>

        <ToolCard
          id="tool-search-messages"
          name="whatsapp_search_messages"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>
            Full-text search across all chats. Every word must match; <code>&quot;exact phrases&quot;</code> and{' '}
            <code>prefix*</code> work; matching ignores case and accents. Results are newest first, with hits marked{' '}
            <code>**like this**</code> in the snippet.
          </p>
          <ScrollTable label="whatsapp_search_messages inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>query</code>
                </td>
                <td>string</td>
                <td>Required</td>
              </tr>
              <tr>
                <td>
                  <code>chatId</code> / <code>senderId</code>
                </td>
                <td>string?</td>
                <td>Narrow to one chat or sender</td>
              </tr>
              <tr>
                <td>
                  <code>after</code> / <code>before</code>
                </td>
                <td>ISO time?</td>
                <td>Date range</td>
              </tr>
              <tr>
                <td>
                  <code>hasMedia</code>
                </td>
                <td>boolean?</td>
                <td>Only messages with attachments</td>
              </tr>
              <tr>
                <td>
                  <code>limit</code>
                </td>
                <td>integer</td>
                <td>Default 20, max 100</td>
              </tr>
              <tr>
                <td>
                  <code>cursor</code>
                </td>
                <td>string?</td>
                <td>From the previous page</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ results: { message, snippet }[], nextCursor }'}</code>.
          </p>
          <CodeBlock
            className={s.block}
            title="call"
            code={`{ "query": "\\"wifi password\\"", "after": "2026-03-01T00:00:00Z", "limit": 5 }`}
          />
        </ToolCard>

        <ToolCard
          id="tool-get-message"
          name="whatsapp_get_message"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>One message with the messages around it and the message it quoted, so the assistant reads it in context.</p>
          <ScrollTable label="whatsapp_get_message inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>chatId</code>, <code>messageId</code>
                </td>
                <td>string</td>
                <td>Required</td>
              </tr>
              <tr>
                <td>
                  <code>contextBefore</code> / <code>contextAfter</code>
                </td>
                <td>integer</td>
                <td>Default 5 each, max 50</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ message, quoted, before, after }'}</code>. <code>before</code> and <code>after</code>{' '}
            are oldest first and exclude the target; <code>quoted</code> is <code>null</code> when it isn&apos;t stored.
          </p>
        </ToolCard>

        <ToolCard
          id="tool-send-text"
          name="whatsapp_send_text"
          tags={
            <>
              {sendTag}
              <span className={ui.tag}>hidden when read-only</span>
            </>
          }
        >
          <p>Sends a text message, optionally as a reply that quotes an earlier message in the same chat.</p>
          <ScrollTable label="whatsapp_send_text inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>chatId</code>
                </td>
                <td>string</td>
                <td>JID, or digits with country code</td>
              </tr>
              <tr>
                <td>
                  <code>text</code>
                </td>
                <td>string</td>
                <td>1 to 65,536 characters</td>
              </tr>
              <tr>
                <td>
                  <code>replyTo</code>
                </td>
                <td>string?</td>
                <td>Message id to quote</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ message }'}</code>, usually with <code>status: &quot;pending&quot;</code>. Delivery and
            read receipts update it afterwards.
          </p>
          <div className={`${ui.callout} ${ui.calloutWarn}`}>
            <WarningIcon />
            <p>
              <strong>This is visible to real people.</strong> Hidden unless sending is enabled and the client&apos;s token carries{' '}
              <code>whatsapp:send</code>. Hosted sends are limited to 10/minute and 200/day by default; keep your client&apos;s tool
              approval on.
            </p>
          </div>
        </ToolCard>

        <ToolCard
          id="tool-send-media"
          name="whatsapp_send_media"
          tags={
            <>
              {sendTag}
              <span className={ui.tag}>hidden when read-only</span>
            </>
          }
        >
          <p>
            Sends an image, video, audio, voice note, document, or sticker from base64 data or a public URL. The MIME type must match{' '}
            <code>kind</code>. The decoded file must fit within the server&apos;s media limit: 8 MiB by default on the hosted stack,
            16 MiB on the standalone server.
          </p>
          <ScrollTable label="whatsapp_send_media inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>chatId</code>
                </td>
                <td>string</td>
                <td>Required</td>
              </tr>
              <tr>
                <td>
                  <code>kind</code>
                </td>
                <td>
                  <code>image | video | audio | voice | document | sticker</code>
                </td>
                <td>
                  Stickers must be <code>image/webp</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>source</code>
                </td>
                <td>object</td>
                <td>
                  <code>{'{ type: "base64", data, mimeType, fileName? }'}</code> or{' '}
                  <code>{'{ type: "url", url, mimeType?, fileName? }'}</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>caption</code>
                </td>
                <td>string?</td>
                <td>Not for audio, voice, or stickers</td>
              </tr>
              <tr>
                <td>
                  <code>replyTo</code>
                </td>
                <td>string?</td>
                <td>Message id to quote</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p>
            URL sources are fetched by the server from public addresses only (no private, loopback, or metadata ranges, re-checked on
            each redirect) within 30 seconds.
          </p>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ message }'}</code>.
          </p>
          <div className={`${ui.callout} ${ui.calloutWarn}`}>
            <WarningIcon />
            <p>
              <strong>This is visible to real people.</strong> Same sending switch, <code>whatsapp:send</code> scope, and rate limits
              as <code>whatsapp_send_text</code>.
            </p>
          </div>
        </ToolCard>

        <ToolCard
          id="tool-download-media"
          name="whatsapp_download_media"
          tags={
            <>
              {readTag}
              <span className={ui.tag}>read-only</span>
            </>
          }
        >
          <p>
            Fetches a message&apos;s attachment. Files within <code>maxInlineBytes</code> come back inline as base64, and common image
            formats up to 5 MiB also as an image block the assistant can see.
          </p>
          <ScrollTable label="whatsapp_download_media inputs">
            <thead>
              <tr>
                <th>Input</th>
                <th>Type</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>chatId</code>, <code>messageId</code>
                </td>
                <td>string</td>
                <td>Required</td>
              </tr>
              <tr>
                <td>
                  <code>maxInlineBytes</code>
                </td>
                <td>integer</td>
                <td>Default 2,000,000, max 10,000,000</td>
              </tr>
            </tbody>
          </ScrollTable>
          <p className={s.returns}>
            <strong>Returns</strong> <code>{'{ media, inline, dataBase64, savedPath }'}</code>. On the hosted service downloads are
            inline only: <code>savedPath</code> is <code>null</code>, and a file above <code>maxInlineBytes</code> returns{' '}
            <code>media_unavailable</code> asking you to retry with a larger <code>maxInlineBytes</code>. The standalone server writes
            larger files under its media directory and returns <code>savedPath</code>.
          </p>
          <p>Old media that WhatsApp no longer serves returns <code>media_unavailable</code>.</p>
        </ToolCard>
      </section>

      {/* SELF-HOSTING */}
      <section id="self-hosting" data-doc-section="true" aria-labelledby="selfhost-h">
        <p className={s.crumb}>Operate</p>
        <SectionTitle id="selfhost-h">Self-hosting</SectionTitle>
        <p className={s.lead}>
          Run the same server on hardware you control. Choose the single-user server for yourself, or the multi-user stack to host
          accounts for others.
        </p>
        <div className={s.grid2}>
          <a className={`${s.miniCard} ${s.miniCardLink}`} href="#selfhost-single">
            <h3>Single-user server</h3>
            <p>One container, one WhatsApp, a static bearer token. In the repo root.</p>
          </a>
          <a className={`${s.miniCard} ${s.miniCardLink}`} href="#selfhost-hosted">
            <h3>Multi-user stack</h3>
            <p>Better Auth accounts, OAuth for clients, Postgres, and Caddy for HTTPS. What this site runs.</p>
          </a>
        </div>

        <SubHeading id="selfhost-single">Single-user server</SubHeading>
        <p>
          Requires Docker with Compose, and Node 24+ with pnpm 9 for the one-time setup and pairing helper. You can also copy{' '}
          <code>.env.example</code> to <code>.env</code>, generate the two secrets with <code>openssl</code>, and pair through any
          MCP client.
        </p>
        <CodeBlock
          className={s.block}
          title="terminal"
          code={`git clone ${repoUrl} && cd whatsapp-mcp
pnpm install --frozen-lockfile
pnpm init:env   # creates .env (mode 600) with WHATSAPP_MCP_TOKEN + WHATSAPP_MCP_DATA_ENCRYPTION_KEY
docker compose up -d --build
curl http://127.0.0.1:8787/healthz
pnpm pair       # scan the QR drawn in the terminal once`}
        />
        <p>
          The port is published on <code>127.0.0.1</code> only. Clients send <code>Authorization: Bearer &lt;token&gt;</code>; set{' '}
          <code>WHATSAPP_MCP_READ_ONLY=true</code> to hide the send tools. Back up{' '}
          <code>WHATSAPP_MCP_DATA_ENCRYPTION_KEY</code> separately from the data volume—losing it makes encrypted data unrecoverable—and
          stop the server before backing up the volume or <code>./data</code>. For other machines, use Tailscale Serve, or Tailscale
          Funnel or a Cloudflare Tunnel for cloud clients. Full guide:{' '}
          <a href={`${repoUrl}/blob/main/docs/hosting.md`} target="_blank" rel="noreferrer noopener">
            docs/hosting.md in the repo
          </a>
          .
        </p>

        <SubHeading id="selfhost-hosted">Multi-user stack</SubHeading>
        <p>
          Three services in <code>hosted/compose.yaml</code>: the app (Next.js pages, Better Auth, the <code>/mcp</code> endpoint, and
          the per-user WhatsApp session manager), Postgres 17, and an optional Caddy TLS profile. Compose project name is{' '}
          <code>whatsapp-mcp-hosted</code>; use <code>-p</code> to run more than one stack on a host.
        </p>
        <CodeBlock
          className={s.block}
          title="terminal"
          code={`pnpm init:env:hosted   # creates hosted/.env (mode 600) with BETTER_AUTH_SECRET, POSTGRES_PASSWORD, HOSTED_DATA_ENCRYPTION_KEY
# or: cp hosted/.env.example hosted/.env && chmod 600 hosted/.env and fill in the secrets yourself
# Edit hosted/.env: APP_URL=https://<domain>, DOMAIN=<domain>, email provider (Nightmail or SMTP)
docker compose -f hosted/compose.yaml up -d --build
docker compose -f hosted/compose.yaml --profile tls up -d --build   # with Caddy
curl https://$DOMAIN/healthz`}
        />
        <ScrollTable label="Multi-user services">
          <thead>
            <tr>
              <th>Service</th>
              <th>Image / build</th>
              <th>Storage</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>postgres</code>
              </td>
              <td>
                <code>postgres:17-alpine</code>, health-checked; no host port published
              </td>
              <td>Volume <code>pgdata</code> at <code>/var/lib/postgresql/data</code></td>
            </tr>
            <tr>
              <td>
                <code>app</code>
              </td>
              <td>
                Built from <code>hosted/Dockerfile</code>; runs <code>node dist/server/main.js</code>
              </td>
              <td>
                Volume <code>userdata</code> at <code>/data</code>; published on <code>127.0.0.1:$&#123;HOSTED_PORT:-3000&#125;</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>caddy</code>
              </td>
              <td>
                <code>caddy:2-alpine</code>, profile <code>tls</code>; ports 80 and 443
              </td>
              <td>
                Volumes <code>caddy_data</code> and <code>caddy_config</code>
              </td>
            </tr>
          </tbody>
        </ScrollTable>
        <p>
          Migrations run at every boot and are idempotent; <code>node dist/server/migrate.js</code> runs them alone. Startup also runs
          data-protection preflight: existing plaintext per-user <code>whatsapp.db</code>/<code>auth/</code> is migrated automatically
          to the encrypted format (credentials preserved so reconnect needs no QR; expired/over-cap messages purged) and every
          encrypted entry is verified before the app listens. A missing or wrong <code>HOSTED_DATA_ENCRYPTION_KEY</code>, tampered
          data, or corrupt key file fails closed with a clear error and the process does not serve or report healthy. Back up{' '}
          <code>userdata</code> and the master key separately before upgrading. Email delivery is optional: configure Nightmail
          (recommended) with <code>HOSTED_EMAIL_PROVIDER=nightmail</code>, a workspace API key in <code>NIGHTMAIL_API_KEY</code>, and{' '}
          <code>HOSTED_EMAIL_FROM</code>, or use SMTP via <code>HOSTED_SMTP_*</code>, for password-reset and verification email. In
          production without an email provider those requests return <code>503 email_unavailable</code>, and{' '}
          <code>HOSTED_REQUIRE_EMAIL_VERIFICATION=true</code> is a startup error.
        </p>
        <ScrollTable label="Multi-user environment variables">
          <thead>
            <tr>
              <th>Variable</th>
              <th>Purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>APP_URL</code>
              </td>
              <td>
                Public origin, e.g. <code>https://wa.example.com</code>. OAuth issuer, MCP resource (
                <code>APP_URL/mcp</code>), and emailed reset/verification links derive from it. Must be HTTPS except loopback.
              </td>
            </tr>
            <tr>
              <td>
                <code>DOMAIN</code>
              </td>
              <td>
                Host part of <code>APP_URL</code>, used by Caddy for certificates.
              </td>
            </tr>
            <tr>
              <td>
                <code>APP_NAME</code>
              </td>
              <td>
                Product name served by <code>/api/config</code>. Default <code>WhatsApp MCP</code>.
              </td>
            </tr>
            <tr>
              <td>
                <code>BETTER_AUTH_SECRET</code>
              </td>
              <td>
                Signs sessions and tokens and protects OAuth signing keys. At least 32 characters; generate with{' '}
                <code>openssl rand -base64 48</code>.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_DATA_ENCRYPTION_KEY</code>
              </td>
              <td>
                Required master key wrapping each account&apos;s random data key for the encrypted message store and WhatsApp
                credentials at rest. 32 random bytes as base64 or hex; generate with <code>openssl rand -base64 32</code>. Keep it in{' '}
                <code>hosted/.env</code> (mode 600) or a deployment secret store only, never in <code>userdata</code> or the same
                backup; missing/invalid fails startup in every environment. Back it up separately: losing it makes encrypted user data
                and backups unrecoverable.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_DATA_ENCRYPTION_KEY_ID</code>
              </td>
              <td>
                Key id recorded in per-user wrapped-key envelopes (default <code>1</code>). Supports future master-key rotation;
                changing it without re-wrapping key files fails closed.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_MESSAGE_RETENTION_DAYS</code>, <code>HOSTED_MAX_STORED_MESSAGES</code>,{' '}
                <code>HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS</code>
              </td>
              <td>
                Bounded retention per account: max message age (default <code>30</code> days), message cap (default{' '}
                <code>10000</code>), and periodic sweep interval (default <code>3600</code> s). Cleanup runs at startup, on sweeps,
                and after writes; expired/over-cap rows and their search tokens are deleted and vacuumed on startup/sweeps.
              </td>
            </tr>
            <tr>
              <td>
                <code>POSTGRES_DB</code>, <code>POSTGRES_USER</code>, <code>POSTGRES_PASSWORD</code>
              </td>
              <td>
                Database credentials. Compose builds <code>DATABASE_URL</code> from these; set <code>DATABASE_URL</code> yourself when
                running outside compose.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_PORT</code>
              </td>
              <td>Host port bound on 127.0.0.1 (default 3000). Caddy proxies to app:3000 inside the network.</td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_TRANSPORT</code>
              </td>
              <td>
                <code>baileys</code> for real WhatsApp; <code>fake</code> gives in-memory demo pairing for smoke tests.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_SIGNUP_ENABLED</code>, <code>HOSTED_SIGNUP_ALLOWLIST</code>
              </td>
              <td>Close sign-ups, or allow only listed emails or @domains.</td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_DCR_ENABLED</code>
              </td>
              <td>
                Dynamic Client Registration fallback (default true). Client ID Metadata Documents are always supported.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_EMAIL_PROVIDER</code>, <code>HOSTED_EMAIL_FROM</code>
              </td>
              <td>
                <code>nightmail</code> (recommended), <code>smtp</code>, or <code>log</code> (development only; fails closed in
                production). When unset, <code>NIGHTMAIL_API_KEY</code> selects Nightmail, SMTP settings select SMTP, and otherwise
                links are logged locally. <code>HOSTED_EMAIL_FROM</code> is the sender, e.g.{' '}
                <code>WhatsApp MCP &lt;noreply@example.com&gt;</code>; required for Nightmail and accepted for SMTP when{' '}
                <code>HOSTED_SMTP_FROM</code> is unset.
              </td>
            </tr>
            <tr>
              <td>
                <code>NIGHTMAIL_API_KEY</code>, <code>NIGHTMAIL_API_URL</code>
              </td>
              <td>
                Nightmail HTTP API provider for password reset and verification. Create a lasting workspace API key in the Nightmail
                dashboard with send permission limited to the sending domain you verified there (for example{' '}
                <code>your-domain.com</code>); keep it
                in <code>hosted/.env</code> and never commit it. <code>NIGHTMAIL_API_URL</code> defaults to{' '}
                <code>https://nightmail.dev</code>. Sends are JSON <code>POST /v1/emails/send</code> with{' '}
                <code>kind: &quot;transactional&quot;</code> and a 10 s timeout.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_SMTP_HOST</code>, <code>HOSTED_SMTP_PORT</code>, <code>HOSTED_SMTP_SECURE</code>,{' '}
                <code>HOSTED_SMTP_USER</code>, <code>HOSTED_SMTP_PASS</code>, <code>HOSTED_SMTP_FROM</code>
              </td>
              <td>
                SMTP relay alternative for password reset and verification email. Works with any SMTP relay (for example Resend&apos;s
                SMTP endpoint). Host requires FROM; user and password must be set together; port 587 uses STARTTLS and 465 uses
                implicit TLS. Outside production, an unset provider logs links instead of sending; in production, email flows return
                503 and no link is logged.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_REQUIRE_EMAIL_VERIFICATION</code>
              </td>
              <td>
                Require clicking the emailed verification link before email/password sign-in (default false). Setting it true in
                production requires Nightmail or SMTP.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_RESET_PASSWORD_EXPIRES_IN</code>, <code>HOSTED_VERIFICATION_EXPIRES_IN</code>
              </td>
              <td>Reset and verification token lifetimes in seconds (60–86400; default 3600).</td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_TRUST_PROXY</code>
              </td>
              <td>
                Set true behind Caddy or another proxy so client IPs come from <code>X-Forwarded-For</code>.
              </td>
            </tr>
            <tr>
              <td>
                <code>HOSTED_DATA_DIR</code>
              </td>
              <td>
                Where per-user sessions live inside the container: <code>users/&lt;id&gt;/key.json</code> (wrapped key envelope),
                encrypted <code>auth/</code>, and encrypted <code>whatsapp.db</code>. The image sets <code>/data</code> (volume{' '}
                <code>userdata</code>).
              </td>
            </tr>
            <tr>
              <td>Limits and tokens</td>
              <td>
                <code>HOSTED_MAX_SESSIONS</code> (200), <code>HOSTED_MEDIA_MAX_BYTES</code> (8388608),{' '}
                <code>HOSTED_MCP_RATE_PER_MINUTE</code> (120), <code>HOSTED_SEND_RATE_PER_MINUTE</code> (10),{' '}
                <code>HOSTED_SEND_RATE_PER_DAY</code> (200), <code>HOSTED_PAIRING_RATE_PER_HOUR</code> (10),{' '}
                <code>HOSTED_ACCESS_TOKEN_TTL_SECONDS</code> (900), <code>HOSTED_RECONNECT_ON_BOOT</code> (true), plus{' '}
                <code>HOSTED_ALLOWED_HOSTS</code> for extra Host names.
              </td>
            </tr>
          </tbody>
        </ScrollTable>
        <p>
          Account auth is email/password only. Social sign-in (GitHub/Google) has been removed; legacy{' '}
          <code>GITHUB_CLIENT_*</code> / <code>GOOGLE_CLIENT_*</code> variables in existing env files are ignored at startup and can
          be deleted.
        </p>

        <SubHeading id="selfhost-https">Domain &amp; HTTPS</SubHeading>
        <p>
          Point an A/AAAA record at the host, open ports 80 and 443, and set <code>APP_URL=https://$DOMAIN</code> with{' '}
          <code>DOMAIN=$DOMAIN</code> and <code>HOSTED_TRUST_PROXY=true</code>. Caddy obtains and renews certificates automatically.
          MCP clients and OAuth redirects require HTTPS in production, and emailed reset and verification links are always built from
          <code>APP_URL</code>, so set it to the real public origin before enabling email delivery.
        </p>
        <CodeBlock
          className={s.block}
          title="hosted/Caddyfile"
          code={`{$DOMAIN} {\n\tencode zstd gzip\n\treverse_proxy app:3000 {\n\t\tflush_interval -1\n\t}\n}`}
        />
        <p>
          Behind another proxy or a Cloudflare Tunnel instead? Keep long-lived HTTP responses unbuffered for <code>/mcp</code>,
          forward <code>Host</code> and <code>X-Forwarded-For</code>, set <code>HOSTED_TRUST_PROXY=true</code>, and add extra hostnames
          to <code>HOSTED_ALLOWED_HOSTS</code> if they are not the <code>APP_URL</code> host.
        </p>

        <SubHeading id="selfhost-data">Volumes &amp; backups</SubHeading>
        <ul>
          <li>
            <code>pgdata</code> holds accounts, sessions, OAuth clients and tokens, app settings, reset/verification tokens, and
            signing keys. Losing it invalidates every issued token; back it up on a schedule with <code>pg_dump</code>.
          </li>
          <li>
            <code>userdata</code> holds every user&apos;s wrapped data key (<code>key.json</code>), encrypted WhatsApp credentials, and
            encrypted message store under <code>users/&lt;id&gt;/</code>. The app encrypts all of it at rest (AES-256-GCM envelope
            encryption per account), so backups of the volume are ciphertext; they still need the master key kept separately to be
            readable. Back up <code>hosted/.env</code>/<code>HOSTED_DATA_ENCRYPTION_KEY</code> separately from the volume—losing the
            key makes the data and backups unrecoverable. Keep <code>key.json</code> with the directory; never regenerate it over
            existing encrypted data. Existing plaintext data is migrated automatically at startup (credentials preserved; no QR
            re-pair needed). Unlinking or deleting an account removes that user&apos;s directory.
          </li>
          <li>
            <code>caddy_data</code> and <code>caddy_config</code> hold TLS certificates and Caddy state; keep them across restarts to
            avoid re-issuing certificates.
          </li>
          <li>
            Upgrade with <code>git pull &amp;&amp; docker compose -f hosted/compose.yaml up -d --build</code> after backing up both
            volumes and the master key. Startup migrates plaintext userdata to encrypted format (idempotent, crash-resumable) and
            verifies every encrypted entry; a wrong/missing key fails closed before serving. Keep the pre-upgrade backup until you
            verify health and tools, since older app versions cannot read the encrypted format. Sessions reconnect at boot without
            re-pairing. Run one app instance per deployment: sessions and rate limiters are in memory.
          </li>
        </ul>
      </section>

      {/* LIMITATIONS */}
      <section id="limitations" data-doc-section="true" aria-labelledby="limits-h">
        <p className={s.crumb}>Operate</p>
        <SectionTitle id="limits-h">Limitations</SectionTitle>
        <p className={s.lead}>What this can&apos;t do, and the risks you take on by linking.</p>
        <SubHeading id="limits-ban">Unofficial protocol, real ban risk</SubHeading>
        <p>
          The connection uses <a href="https://github.com/WhiskeySockets/Baileys">Baileys</a>, an open-source reimplementation of
          WhatsApp Web. It is not endorsed by WhatsApp or Meta, and WhatsApp&apos;s terms prohibit unauthorized automated access.
          WhatsApp can log out, restrict, or ban numbers it believes are automated. Reading is lower risk than sending; bulk or
          unsolicited sending is the main trigger. Don&apos;t link a number you can&apos;t afford to lose.
        </p>
        <SubHeading id="limits-delivery">No delivery guarantee</SubHeading>
        <ul>
          <li>
            A send returns once WhatsApp accepts it (<code>pending</code>). Delivery and read receipts arrive later, and a message can
            still fail.
          </li>
          <li>
            Protocol changes on WhatsApp&apos;s side can break linking or sending until Baileys and this service update. There is no
            uptime commitment for WhatsApp itself.
          </li>
          <li>Linked devices are unlinked if your phone stays offline for about 14 days.</li>
        </ul>
        <SubHeading id="limits-history">History and media</SubHeading>
        <ul>
          <li>
            History is what WhatsApp syncs to a newly linked device plus everything received while linked. It is not a full backup.
          </li>
          <li>
            Older media can expire on WhatsApp&apos;s servers; downloading it then returns <code>media_unavailable</code>.
          </li>
          <li>Calls, Status posting, Communities admin, payments, and disappearing-message settings are out of scope.</li>
          <li>
            On the hosted service, downloads are returned inline only and sends are capped at 8 MiB by default (
            <code>HOSTED_MEDIA_MAX_BYTES</code>).
          </li>
        </ul>
        <SubHeading id="limits-accounts">Hosted account and operations limits</SubHeading>
        <ul>
          <li>
            <strong>Revocation is bounded by token lifetime.</strong> Revoking a client removes its consent and refresh tokens, but an
            already-issued access token can keep working until it expires (15 minutes by default).
          </li>
          <li>
            <strong>Account management is self-serve but minimal.</strong> Reset your password by email from the sign-in page (when
            email delivery is configured with Nightmail or SMTP), verify your email when the operator enables or requires it, unlink
            WhatsApp, and delete your account in the dashboard danger zone; deletion unlinks WhatsApp and immediately erases your
            account, sessions, OAuth records, and stored WhatsApp data. There is no admin or support console and no two-factor
            authentication. Without an email provider in production, password-reset and verification requests return{' '}
            <code>503 email_unavailable</code>; resetting a password signs out every session and connected client.
          </li>
          <li>
            <strong>No admin scope.</strong> <code>whatsapp_start_pairing</code> and <code>whatsapp_logout</code> are available to any
            authorized client with <code>whatsapp:read</code>.
          </li>
          <li>
            <strong>Single instance.</strong> WhatsApp sessions, the OAuth session manager, and rate limiters live in one process; run
            one app instance per deployment.
          </li>
          <li>
            <strong>Storage.</strong> Message stores and session credentials are encrypted at rest by the app with per-account data
            keys wrapped by <code>HOSTED_DATA_ENCRYPTION_KEY</code> (stored outside the volume); the running process decrypts data in
            memory to answer tool calls, so a compromised host with the key can still read data. Bounded retention removes messages
            older than 30 days and keeps at most 10,000 per account by default. No downloaded media is persisted on hosted. Restrict
            access to the host/secret store and back up <code>userdata</code> and the master key separately.
          </li>
        </ul>
      </section>

      <section id="acceptable-use" data-doc-section="true" aria-labelledby="aup-h">
        <p className={s.crumb}>Operate</p>
        <SectionTitle id="aup-h">Acceptable use</SectionTitle>
        <p className={s.lead}>This is for one person using their own WhatsApp through their own assistant.</p>
        <div className={s.grid2}>
          <div className={s.miniCard}>
            <h3 className={s.okTitle}>Allowed</h3>
            <ul>
              <li>Searching, summarizing, and reading your own chats</li>
              <li>Replying to people and groups you&apos;re already talking with</li>
              <li>Sending files, reminders, and drafts you approve</li>
            </ul>
          </div>
          <div className={s.miniCard}>
            <h3 className={s.noTitle}>Not allowed</h3>
            <ul>
              <li>Bulk, marketing, or unsolicited messages</li>
              <li>Scraping groups or collecting other people&apos;s data</li>
              <li>Customer-service bots or business lines; use Meta&apos;s Business Platform</li>
              <li>Linking an account that isn&apos;t yours</li>
            </ul>
          </div>
        </div>
        <p>
          Sending is rate-limited and sign-ups can be closed by the operator. Don&apos;t use automation to evade those limits, and
          follow WhatsApp&apos;s own terms for your account.
        </p>
      </section>

      {/* FAQ */}
      <section id="faq" data-doc-section="true" aria-labelledby="faq-h">
        <p className={s.crumb}>Help</p>
        <SectionTitle id="faq-h">FAQ</SectionTitle>
        <h3 className={s.h4}>Is this made by WhatsApp or Meta?</h3>
        <p>
          No. It is an independent project and is not affiliated with, endorsed by, or supported by WhatsApp LLC or Meta Platforms.
        </p>
        <h3 className={s.h4}>Can the service read my messages?</h3>
        <p>
          The server decrypts and indexes messages so tools can search them, so it technically can while running; an operator who also
          holds the master key can decrypt the at-rest store and backups. On disk, message stores and session credentials are encrypted
          per account (AES-256-GCM envelope encryption) and limited by retention (30 days/10,000 messages by default). Data is isolated
          per account and used only to answer your tool calls. Self-host if you need no third party involved.
        </p>
        <h3 className={s.h4}>Does it work with WhatsApp Business?</h3>
        <p>
          The WhatsApp Business app links the same way as a personal account. Using it to message customers at scale is not allowed;
          use Meta&apos;s official Business Platform for that.
        </p>
        <h3 className={s.h4}>Can two people share one WhatsApp?</h3>
        <p>
          No. Each account links its own WhatsApp. On team plans of Claude or Capy, each person signs in separately and reaches only
          their own WhatsApp.
        </p>
        <h3 className={s.h4}>Do I need to re-authenticate after turning on sending?</h3>
        <p>
          Only if the client&apos;s grant lacks <code>whatsapp:send</code>. The consent screen includes it by default; if you left it
          ticked, enabling <strong>Allow sending</strong> exposes the send tools to that client right away. If you unticked it, revoke
          or re-authenticate the client and leave <code>whatsapp:send</code> ticked. Turning sending off hides them for every client.
        </p>
        <h3 className={s.h4}>How do I reset my password or verify my email?</h3>
        <p>
          On the sign-in page, <Link href="/forgot-password">Forgot password?</Link> sends a single-use reset link to your account email
          when the deployment has email delivery configured (Nightmail or SMTP); the link expires after 1 hour, and resetting signs
          out every session and revokes connected clients, so each has to be authorized again. Email verification is optional for the
          operator: with <code>HOSTED_REQUIRE_EMAIL_VERIFICATION=true</code>, click the emailed verification link before email/password
          sign-in. Without an email provider in production, reset and verification requests return{' '}
          <code>503 email_unavailable</code> instead of sending mail.
        </p>
        <h3 className={s.h4}>How do I remove everything?</h3>
        <p>
          Dashboard → Unlink removes your WhatsApp session, encrypted message store, credentials, wrapped data key, and stored media
          from the server, and turns sending off. Dashboard → Delete account goes further: it unlinks WhatsApp and erases your account,
          sign-in records, sessions, connected-client consents and tokens, and all stored WhatsApp data (encrypted store, credentials,
          and key file). Deletion cannot be undone. Messages also expire automatically per retention (30 days and 10,000 messages per
          account by default). Also remove the device on your phone under Linked devices.
        </p>
        <h3 className={s.h4}>My assistant says it&apos;s not connected.</h3>
        <p>
          Check the dashboard status. If it shows <em>Unlinked</em>, the phone unlinked the device or it was idle too long; link again.
          If it shows <em>Connecting</em>, wait a moment. See <a href="#client-troubleshooting">Troubleshooting</a>.
        </p>

        <nav className={s.pager} aria-label="More">
          <a href="#overview">
            <small>Back to top</small>Overview
          </a>
          <Link href="/dashboard">
            <small>Ready?</small>Open the dashboard
          </Link>
        </nav>
      </section>
    </>
  );
}
