import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';

/** Directory (inside the data dir) where media too large to inline is written. */
export const MEDIA_DIR_NAME = 'media';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'video/mp4': '.mp4',
  'video/3gpp': '.3gp',
  'video/quicktime': '.mov',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/amr': '.amr',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'text/plain': '.txt',
};

/** Base MIME type without parameters, lowercased: `audio/ogg; codecs=opus` -> `audio/ogg`. */
export function baseMimeType(mimeType: string): string {
  return mimeType.split(';')[0]!.trim().toLowerCase();
}

function safeSegment(value: string, max: number): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '');
  return cleaned.slice(0, max) || 'x';
}

/** File extension for saved media: the original name's extension when sane, else one derived from the MIME type. */
export function mediaExtension(mimeType: string, fileName: string | null): string {
  const fromName = fileName ? extname(fileName).toLowerCase() : '';
  if (/^\.[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  return EXTENSIONS[baseMimeType(mimeType)] ?? '.bin';
}

/**
 * Write downloaded media to `<dataDir>/media/<chat>_<message><ext>`. Both id
 * parts are reduced to `[A-Za-z0-9._-]`, so a hostile id can never escape the
 * media directory. Files are owner-only (0600) in an owner-only directory.
 */
export async function saveMediaFile(
  dataDir: string,
  ref: { chatId: string; messageId: string },
  mimeType: string,
  fileName: string | null,
  data: Uint8Array,
): Promise<string> {
  const dir = resolve(dataDir, MEDIA_DIR_NAME);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const name = `${safeSegment(ref.chatId, 100)}_${safeSegment(ref.messageId, 100)}${mediaExtension(mimeType, fileName)}`;
  const path = join(dir, name);
  const rel = relative(dir, path);
  if (!rel || rel.startsWith('..') || rel.includes(sep)) throw new Error('Refusing to write media outside the media directory');
  await writeFile(path, data, { mode: 0o600 });
  return path;
}
