/** Duplicate-comparison key; must match server/pb_hooks/lib/util.js and the Telegram bot. */
export function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}
