const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// jane@example.com via quiet-river-stone → jane_at_example.com_quiet-river-stone@duck.com
export function replyAddress(recipient: string, alias: string): string | null {
    const to = recipient.trim().toLowerCase();
    const local = alias.trim().toLowerCase().replace(/@duck\.com$/, "");
    if (!EMAIL.test(to) || !/^[a-z0-9-]+$/.test(local)) return null;
    return `${to.replace("@", "_at_")}_${local}@duck.com`;
}

// RFC 6068: local part may hold "+", "?", "#".
export function mailto(address: string): string {
    const at = address.lastIndexOf("@");
    return `mailto:${encodeURIComponent(address.slice(0, at))}@${address.slice(at + 1)}`;
}
