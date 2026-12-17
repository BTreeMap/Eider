import { useState } from "react";
import { KeyRound } from "lucide-react";
import * as session from "../session.ts";
import type { Keys } from "../vault.ts";
import { Button, Card, CopyButton, Field, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

type Mode = "sign-in" | "register" | "recover";

export function SignIn({ onUnlock }: { onUnlock: (keys: Keys) => void }) {
    const [mode, setMode] = useState<Mode>("sign-in");
    const [input, setInput] = useState("");
    const [issued, setIssued] = useState<{ keys: Keys; code: string } | null>(null);
    const { busy, error, run } = useAction();

    if (issued) {
        return (
            <Card className="grid gap-4">
                <h2 className="text-lg font-medium tracking-tight">Save your recovery code</h2>
                <p className="text-sm text-muted">
                    If you lose every passkey, this code is the only way back to your aliases. Eider shows it once.
                </p>
                <code className="rounded-lg border border-line bg-white/[0.03] p-3 font-mono text-sm break-all">{issued.code}</code>
                <div className="flex flex-wrap gap-2">
                    <CopyButton text={issued.code} />
                    <Button onClick={() => onUnlock(issued.keys)}>I saved it</Button>
                </div>
            </Card>
        );
    }

    const submit = () =>
        run(async () => {
            if (mode === "sign-in") onUnlock(await session.signIn());
            if (mode === "recover") onUnlock(await session.recover(input));
            if (mode === "register") setIssued(await session.register(input));
        });

    const switchTo = (m: Mode) => {
        setMode(m);
        setInput("");
    };

    return (
        <Card className="grid gap-4">
            <h2 className="text-lg font-medium tracking-tight">
                {mode === "sign-in" ? "Unlock your aliases" : mode === "register" ? "Create an account" : "Recover access"}
            </h2>
            {mode === "register" && (
                <Field label="Invite" value={input} onChange={(e) => setInput(e.target.value)} hint="Run `eider invite` on the server." />
            )}
            {mode === "recover" && (
                <Field
                    label="Recovery code"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    autoComplete="off"
                    hint="You will register a new passkey."
                />
            )}
            {error && <Notice>{error}</Notice>}
            <Button onClick={submit} disabled={busy || (mode !== "sign-in" && !input.trim())}>
                <KeyRound size={18} aria-hidden />
                {mode === "sign-in" ? "Sign in with passkey" : "Continue with passkey"}
            </Button>
            <div className="flex flex-wrap justify-center gap-1 text-sm">
                {mode !== "sign-in" && <Button tone="quiet" onClick={() => switchTo("sign-in")}>Sign in</Button>}
                {mode !== "register" && <Button tone="quiet" onClick={() => switchTo("register")}>Use an invite</Button>}
                {mode !== "recover" && <Button tone="quiet" onClick={() => switchTo("recover")}>Lost your passkeys?</Button>}
            </div>
        </Card>
    );
}
