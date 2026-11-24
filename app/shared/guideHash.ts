/**
 * A short fingerprint of a guide as sent (FNV-1a over its JSON), shared by phone and server. The phone tells the server
 * which versions it already holds; the server doesn't send the same bytes twice. A mismatch only means one resend.
 */
export function guideHash(guide: unknown): string {
  const s = JSON.stringify(guide) ?? "";
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + s.length.toString(36);
}
