import { PLATFORMS, type Platform } from '../src/index.ts';

/** Form fields that a shared link carries, next to the platform. */
export const SHARE_FIELDS = ['rules', 'url', 'method', 'country', 'cookies', 'headers', 'files', 'headersfile', 'toml', 'tomlfile', 'bulk', 'urls', 'roles', 'html-handling', 'not-found'] as const;
const VERSION = 1;
/** Far more than any real rules file, and small enough to stay quick. */
const MAX_LENGTH = 200_000;

/** Pack the form into text that is safe after the "#" of a link. Empty fields are left out. */
export function encodeShare(state: Record<string, string>): string {
  const kept: Record<string, string | number> = { v: VERSION, platform: state.platform ?? '' };
  for (const id of SHARE_FIELDS) if (state[id]) kept[id] = state[id];
  const bytes = new TextEncoder().encode(JSON.stringify(kept));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Read a shared link back. Returns nothing when the text is damaged or not ours. */
export function decodeShare(text: string): Record<string, string> | undefined {
  if (!text || text.length > MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
    const record = data as Record<string, unknown>;
    if (record.v !== VERSION || !PLATFORMS.includes(record.platform as Platform)) return undefined;
    const state: Record<string, string> = { platform: record.platform as string };
    // Only known fields, and only text, are taken from a link.
    for (const id of SHARE_FIELDS) if (typeof record[id] === 'string') state[id] = record[id];
    // Links made before the other Workers settings were added had one tick box.
    if (record['html-none'] === '1') state['html-handling'] = 'none';
    return state;
  } catch {
    return undefined;
  }
}
