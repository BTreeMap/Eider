// Site = host of https://<site>/ by URL Standard. Pasted link keeps host. Stays as typed, lowercased: bücher.de, no punycode.
// "" for empty, null if refused. Chrome escapes space instead of refusing it: forbidden characters are checked here.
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
