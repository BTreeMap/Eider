// With "Limit sites to web addresses" on, a site is what the URL Standard accepts as the host of
// https://<site>/. A pasted link keeps only its host. The value stays as typed (lowercased), never
// the parser's rewrite: bücher.de stays bücher.de. Returns "" for empty, null for a refused host.
// Chrome's parser percent-encodes a space (my%20bank) where the standard refuses it, so the standard's
// forbidden domain code points are checked here and every browser agrees.
const forbidden = (host: string) => [...host].some((c) => c <= " " || c === "\u007f" || "#%/:<>?@[\\]^|".includes(c));

export const NOT_WEB_ADDRESS = "Enter a web address, like github.com.";

export function webAddress(raw: string): string | null {
    const typed = raw.trim();
    if (!typed) return "";
    const host = typed
        .replace(/^[a-z][a-z\d+.-]*:\/\//i, "")
        .split(/[/?#]/)[0]
        .replace(/^.*@/, "")
        .replace(/:\d*$/, "")
        .replace(/\.+$/, "")
        .toLowerCase();
    if (!host || (!host.startsWith("[") && forbidden(host))) return null;
    try {
        return new URL(`https://${host}/`).hostname ? host : null;
    } catch {
        return null;
    }
}
