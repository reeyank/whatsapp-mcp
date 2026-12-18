# Contract

Source of truth: `src/contract/models.ts` (data models), `src/contract/tools.ts` (MCP tools), `src/transport/types.ts` (transport), `src/contract/store.ts` (store). This page summarises them; a test fails if a tool is missing here.

## Models

All timestamps are ISO-8601 strings. All ids are strings. Nullable fields are always present (as `null`), never omitted.

**Chat**: `id` (JID), `kind` (`direct` | `group` | `broadcast` | `newsletter`), `name`, `unreadCount`, `lastMessageAt`, `archived`, `pinned`, `mutedUntil`.

**Contact**: `id` (primary JID), `phoneJid`, `lid`, `name` (address book), `pushName` (self-chosen), `isBusiness`.

**Message**: `id`, `chatId`, `senderId`, `senderName`, `fromMe`, `timestamp`, `kind` (`text` | `image` | `video` | `audio` | `voice` | `document` | `sticker` | `location` | `contact` | `reaction` | `poll` | `system` | `unknown`), `text` (body or caption), `media` (MediaInfo or null), `quotedMessageId`, `status` (`pending` | `sent` | `delivered` | `read` | `played` | `failed`, outgoing only), `editedAt`, `deleted`.

**MediaInfo**: `kind` (`image` | `video` | `audio` | `voice` | `document` | `sticker`), `mimeType`, `fileName`, `sizeBytes`, `sha256`, `durationSeconds`, `width`, `height`, `downloadable`.

**ConnectionStatus**: `state` (`disconnected` | `connecting` | `awaiting_pairing` | `connected` | `logged_out`), `transport`, `account` (`{ id, name }` when paired), `pairing` (PairingChallenge while awaiting), `lastError`, `since`.

**PairingChallenge**: `{ method: "qr", qr, expiresAt }` or `{ method: "phone_code", code, expiresAt }`.

**MessageRef**: `{ chatId, messageId }`.

## Tools

Access: `read` (always listed), `send` (hidden when `WHATSAPP_MCP_READ_ONLY=true`), `admin` (pairing/session). Wave: which delivery wave defined the handler; every tool is implemented.

Tool results carry the output object both as `structuredContent` and as the first content block (JSON text). Some tools append an `image` block after it (see below). Errors are `isError: true` with a `<code>: <message>` text. Codes:

- Transport: `not_connected`, `not_paired`, `already_paired`, `not_found`, `media_unavailable`, `rate_limited`, `unsupported`, `internal`
- Store: `invalid_cursor` (malformed, or from a different tool), `invalid_argument`, `closed`
- Handler: `invalid_argument` (e.g. MIME type does not match `kind`, media over the size limit, `phone_code` without `phoneNumber`), `not_found` (message not in the local store), `media_unavailable` (message has no media)
- URL media: `blocked_url`, `too_large`, `fetch_failed`
- Anything unexpected: `internal`

Input that fails the schema (wrong types, `limit` out of range, `confirm` not `true`, a non-ISO `before`) is rejected by the SDK as an `isError` result before the handler runs. Calling a send tool on a read-only server is a JSON-RPC "tool not found" error.

| Tool | Access | Wave | Input | Output |
| --- | --- | --- | --- | --- |
| `whatsapp_get_status` | read | 1 | `{}` | `{ status: ConnectionStatus }` |
| `whatsapp_start_pairing` | admin | 1 | `method` (`qr` default, or `phone_code`), `phoneNumber?` (digits with country code; required for `phone_code`) | `{ status, challenge: PairingChallenge \| null }` (null when already connected) |
| `whatsapp_logout` | admin | 2 | `confirm: true` | `{ status }` |
| `whatsapp_list_chats` | read | 2 | `query?`, `kind?`, `unreadOnly=false`, `includeArchived=false`, `limit=20` (max 100), `cursor?` | `{ chats: Chat[], nextCursor }` |
| `whatsapp_search_contacts` | read | 2 | `query`, `limit=10` (max 50) | `{ contacts: Contact[] }` |
| `whatsapp_list_messages` | read | 2 | `chatId`, `before?`, `after?`, `limit=50` (max 200), `cursor?` | `{ messages: Message[], nextCursor }` (newest first) |
| `whatsapp_search_messages` | read | 2 | `query` (FTS5: phrases, `prefix*`), `chatId?`, `senderId?`, `after?`, `before?`, `hasMedia?`, `limit=20` (max 100), `cursor?` | `{ results: { message, snippet }[], nextCursor }` |
| `whatsapp_get_message` | read | 2 | `chatId`, `messageId`, `contextBefore=5`, `contextAfter=5` (max 50 each) | `{ message, quoted: Message \| null, before: Message[], after: Message[] }` |
| `whatsapp_send_text` | send | 2 | `chatId`, `text` (1-65536 chars), `replyTo?` (message id) | `{ message: Message }` |
| `whatsapp_send_media` | send | 2 | `chatId`, `kind` (MediaKind), `source`, `caption?`, `replyTo?` | `{ message: Message }` |
| `whatsapp_download_media` | read | 2 | `chatId`, `messageId`, `maxInlineBytes=2000000` (max 10 MB) | `{ media: MediaInfo, inline, dataBase64, savedPath }` |

`source` for `whatsapp_send_media` is one of:

- `{ type: "base64", data, mimeType, fileName? }`
- `{ type: "url", url (http/https), mimeType?, fileName? }`

Semantics:

- `whatsapp_start_pairing`: returns `challenge: null` when already connected. Otherwise `qr` reuses the live QR session or, if the unpaired session has expired (`disconnected`/`logged_out`), starts a new one; `phone_code` requests a fresh code. It waits up to 20 seconds for the challenge. When the returned challenge is a QR, an `image` block (`image/png`, base64) with the rendered QR follows the JSON. A live phone code takes precedence over a QR request until it expires. QR payloads are never logged or written to disk.
- `whatsapp_logout`: unlinks and deletes `auth/`; stored messages and media stay.
- `whatsapp_list_chats`: pinned first, then `lastMessageAt` newest first (nulls last). `query` matches the chat name, JID, and for direct chats the contact's names. `name` falls back to the contact's saved name, then push name. `status@broadcast` is hidden unless `kind: "broadcast"`.
- `whatsapp_search_contacts`: one row per person; a contact known by both LID and phone JID is returned once, keyed by the phone JID. Phone digits match regardless of formatting (3+ digits).
- `whatsapp_list_messages`: `before`/`after` are exclusive. Paginate with `nextCursor` toward older messages.
- `whatsapp_search_messages`: results are newest first (not by relevance), so cursors stay stable as messages arrive. Terms are literal (FTS operators are inert); all words must match; `"phrases"` and `prefix*` are supported; case- and accent-insensitive. Snippets mark hits as `**term**`. `status@broadcast` is excluded unless `chatId` names it.
- `whatsapp_get_message`: `before`/`after` are oldest first and exclude the target; `quoted` is looked up in the same chat and is null when not stored.
- `whatsapp_send_text` / `whatsapp_send_media`: `chatId` is a JID (bare digits with country code are accepted as a phone JID). `replyTo` quotes a message in the same chat; the stored raw payload is used for the quote preview when it is not in the adapter's memory. The returned message usually has `status: "pending"`; receipts update it in the store.
- `whatsapp_send_media`: the decoded file must be at most `WHATSAPP_MCP_MEDIA_MAX_BYTES` (16 MiB default). MIME type: `source.mimeType`, else the URL's `Content-Type`; it must match `kind` (`image/*`, `video/*`, `audio/*` for `audio`/`voice`, `image/webp` for `sticker`, anything for `document`). Captions are not supported on `audio`, `voice`, or `sticker`. URL sources are fetched server-side from public addresses only (no loopback, private, link-local, metadata, or other reserved ranges, re-checked on each of up to 5 redirects), within 30 seconds; `fileName` defaults to the URL's last path segment.
- `whatsapp_download_media`: if the file is at most `maxInlineBytes` it is returned as `dataBase64` (`inline: true`), and JPEG/PNG/GIF/WebP images up to 5 MiB also get an `image` block. Larger files are written to `<dataDir>/media/<chat>_<message>.<ext>` (ids reduced to `[A-Za-z0-9._-]`, mode 0600) and `savedPath` is returned; `maxInlineBytes: 0` always saves. `media.sizeBytes` is the downloaded size. Expired media gives `media_unavailable`.

Annotations: read tools are `readOnlyHint: true, idempotentHint: true`; send tools are `openWorldHint: true, idempotentHint: false`; `whatsapp_logout` is `destructiveHint: true`.

## Transport events

| Event | Payload |
| --- | --- |
| `connection` | `{ status: ConnectionStatus }` |
| `messages` | `{ source: "live" \| "history", items: { message: Message, raw: string \| null }[] }` |
| `message_update` | `{ ref: MessageRef, patch: { status?, text?, editedAt?, deleted? } }` |
| `chats` | `{ chats: Chat[] }` |
| `chat_update` | `{ chatId, patch: Partial<Chat> }` |
| `contacts` | `{ contacts: Contact[] }` |
