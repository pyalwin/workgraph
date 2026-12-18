interface ParsedAddress {
  email: string;
  name: string | null;
}

/**
 * Parse "Name <email@x.com>" / "<email@x.com>" / "email@x.com" → ParsedAddress.
 * Lowercases the email and trims angle-bracket quoting. Returns null for
 * unparseable input.
 */
export function parseEmailAddress(raw: string | null | undefined): ParsedAddress | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const angle = s.match(/^(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
  if (angle) {
    const name = angle[1].replace(/^["']|["']$/g, '').trim() || null;
    return { email: angle[2].toLowerCase(), name };
  }
  if (/^[^\s<>]+@[^\s<>]+$/.test(s)) return { email: s.toLowerCase(), name: null };
  return null;
}
