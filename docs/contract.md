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

Access: `read` (always listed), `send` (hidden when `WHATSAPP_MCP_READ_ONLY=true`), `admin` (pairing/session). Wave: which build implements the handler; every tool is listed with its final schema now.

Tool results carry the output object both as `structuredContent` and as JSON text content. Errors are `isError: true` with a `<code>: <message>` text.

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

Planned content conventions (Wave 2): `whatsapp_start_pairing` adds an `image` content block with a rendered QR PNG; `whatsapp_download_media` adds an `image` content block for inline images.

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
