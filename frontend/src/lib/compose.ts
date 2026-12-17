const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// DDG reply format: jane@example.com via alias quiet-river → jane_at_example.com_quiet-river@duck.com
export function replyAddress(recipient: string, alias: string): string | null {
    const to = recipient.trim().toLowerCase();
    const local = alias.trim().toLowerCase().replace(/@duck\.com$/, "");
    if (!EMAIL.test(to) || !/^[a-z0-9-]+$/.test(local)) return null;
    return `${to.replace("@", "_at_")}_${local}@duck.com`;
}
