import { useEffect, useRef, useState, type ReactNode } from "react";
import { Fingerprint, Ticket } from "lucide-react";
import { Button } from "#kit/Button.tsx";
import { Gate } from "#kit/Gate.tsx";
import { Note } from "#kit/Note.tsx";
import { eider } from "../face.tsx";
import * as session from "../session.ts";
import type { Keys } from "../vault.ts";
import { useAction } from "./useAction.ts";

export function Locked({ onUnlock, auto, children }: { onUnlock: (keys: Keys) => Promise<void>; auto: boolean; children?: ReactNode }) {
    const [creating, setCreating] = useState(false);
    const [invite, setInvite] = useState("");
    const { busy, error, run } = useAction();
    const started = useRef(false);

    // In a browser that has unlocked before, the passkey prompt opens with the page.
    // A dismissed prompt, or a browser that wants a tap first, just leaves the button.
    useEffect(() => {
        if (!auto || started.current) return;
        const open = () => {
            started.current = true;
            void run(async () => {
                try {
                    await onUnlock(await session.signIn());
                } catch (e) {
                    if (!(e instanceof DOMException && e.name === "NotAllowedError")) throw e;
                }
            });
        };
        if (document.visibilityState === "visible") return open();
        const onShow = () => document.visibilityState === "visible" && open();
        document.addEventListener("visibilitychange", onShow, { once: true });
        return () => document.removeEventListener("visibilitychange", onShow);
        // Runs once, on the first render of a page load.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const other = (
        <Button kind="quiet" onClick={() => setCreating(!creating)}>
            {creating ? "Unlock" : "New vault"}
        </Button>
    );
    return (
        <Gate face={eider} foot={other}>
            {creating && (
                <>
                    <label className="field">
                        <Ticket size={20} aria-hidden />
                        <input aria-label="Invite" placeholder="Invite" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} value={invite} onChange={(e) => setInvite(e.target.value)} />
                    </label>
                    <p className="soft">Only your passkeys can open this vault. If you lose them all, nobody can.</p>
                </>
            )}
            <Button kind="main" icon={Fingerprint} busy={busy} disabled={creating && !invite.trim()} onClick={() => run(async () => onUnlock(await (creating ? session.register(invite) : session.signIn())))}>
                {creating ? "Create vault" : "Unlock"}
            </Button>
            {error && <Note>{error}</Note>}
            {children}
        </Gate>
    );
}
