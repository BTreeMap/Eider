import { useState } from "react";
import { Mail } from "lucide-react";
import { Slip } from "#kit/Copy.tsx";
import { mailto, replyAddress } from "../lib/compose.ts";

// DuckDuckGo relays email sent from the account's own inbox to this special address.
export function Write({ from, inbox }: { from: string; inbox: string | undefined }) {
    const [to, setTo] = useState("");
    const via = replyAddress(to, from);
    return (
        <section className="group">
            <div className="field first">
                <Mail size={20} aria-hidden />
                <input type="email" autoFocus aria-label="Recipient" placeholder="Recipient" value={to} onChange={(e) => setTo(e.target.value)} />
                <a className="button main" href={via ? mailto(via) : undefined} aria-disabled={!via}>
                    Write
                </a>
            </div>
            <p className="soft small">
                The recipient sees only this alias. Send it from {inbox || "the inbox behind this Duck account"}
                {via ? <> to <Slip text={via} what="address" /></> : "."}
            </p>
        </section>
    );
}
