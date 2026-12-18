import { useState } from "react";
import { KeyRound } from "lucide-react";
import * as session from "../session.ts";
import type { Keys } from "../vault.ts";
import { Button, Card, Field, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

export function SignIn({ onUnlock }: { onUnlock: (keys: Keys) => void }) {
    const [registering, setRegistering] = useState(false);
    const [invite, setInvite] = useState("");
    const { busy, error, run } = useAction();

    const submit = () => run(async () => onUnlock(await (registering ? session.register(invite) : session.signIn())));

    return (
        <Card className="grid gap-4">
            <h2 className="text-lg font-medium tracking-tight">{registering ? "Create an account" : "Unlock your aliases"}</h2>
            {registering && (
                <>
                    <Field label="Invite" value={invite} onChange={(e) => setInvite(e.target.value)} hint="Run `eider invite` on the server." />
                    <Notice tone="info">Only your passkeys can open the vault. Add a second one under Settings so losing one does not lose your aliases.</Notice>
                </>
            )}
            {error && <Notice>{error}</Notice>}
            <Button onClick={submit} disabled={busy || (registering && !invite.trim())}>
                <KeyRound size={18} aria-hidden />
                {registering ? "Continue with passkey" : "Unlock with passkey"}
            </Button>
            <div className="flex justify-center text-sm">
                <Button tone="quiet" onClick={() => setRegistering(!registering)}>
                    {registering ? "Unlock instead" : "Use an invite"}
                </Button>
            </div>
        </Card>
    );
}
