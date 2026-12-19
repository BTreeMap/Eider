import { useEffect, useRef, useState } from "react";
import { KeyRound, LoaderCircle } from "lucide-react";
import * as session from "../session.ts";
import type { Keys } from "../vault.ts";
import { Button, Card, Field, Notice } from "./kit.tsx";
import { TITLE } from "./style.ts";
import { useAction } from "./useAction.ts";

export function SignIn({ onUnlock, auto }: { onUnlock: (keys: Keys) => Promise<void>; auto: boolean }) {
    const [registering, setRegistering] = useState(false);
    const [invite, setInvite] = useState("");
    const { busy, error, run } = useAction();
    const started = useRef(false);

    const submit = () => run(async () => onUnlock(await (registering ? session.register(invite) : session.signIn())));

    // On a device that has unlocked before, open the passkey prompt as the page loads.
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

    return (
        <Card className="grid grid-cols-1 gap-4">
            <h2 className={TITLE}>{registering ? "Create your vault" : "Unlock your vault"}</h2>
            {registering && (
                <>
                    <Field label="Invite" value={invite} onChange={(e) => setInvite(e.target.value)} hint={<>Whoever runs this server can make one with <code className="font-mono">eider invite</code>.</>} autoComplete="off" spellCheck={false} />
                    <Notice tone="info">Only your passkeys can open this vault. Add a second one in Settings as a backup.</Notice>
                </>
            )}
            {error && <Notice>{error}</Notice>}
            <Button onClick={submit} disabled={busy || (registering && !invite.trim())}>
                {busy ? <LoaderCircle size={18} className="motion-safe:animate-spin" aria-hidden /> : <KeyRound size={18} aria-hidden />}
                {registering ? "Create with passkey" : "Unlock with passkey"}
            </Button>
            <div className="flex justify-center">
                <Button tone="quiet" onClick={() => setRegistering(!registering)}>
                    {registering ? "Unlock instead" : "Use an invite"}
                </Button>
            </div>
        </Card>
    );
}
