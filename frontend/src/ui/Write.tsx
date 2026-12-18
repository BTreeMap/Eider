import { useState } from "react";
import { mailto, replyAddress } from "../lib/compose.ts";
import { Address } from "./kit.tsx";
import { buttonClass, INPUT } from "./style.ts";

// DuckDuckGo relays mail sent from the account's forwarding inbox to this special address.
export function Write({ from, inbox }: { from: string; inbox: string | undefined }) {
    const [to, setTo] = useState("");
    const via = replyAddress(to, from);
    return (
        <div className="mt-2 grid grid-cols-1 gap-2 border-t border-line pt-3">
            <input type="email" autoFocus aria-label={`Recipient for mail from ${from}`} placeholder="Recipient's email" className={INPUT} value={to} onChange={(e) => setTo(e.target.value)} />
            {via && (
                <>
                    <Address value={via} />
                    <a href={mailto(via)} className={buttonClass()}>
                        Write email
                    </a>
                </>
            )}
            <p className="text-sm text-muted">Send it from {inbox || "the inbox this Duck account forwards to"}. The recipient sees this alias as the sender.</p>
        </div>
    );
}
