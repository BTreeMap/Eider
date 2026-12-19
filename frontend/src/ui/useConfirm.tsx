import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isOn, setOn, type Switch } from "../local.ts";
import { Button } from "./kit.tsx";
import { TITLE } from "./style.ts";

export interface Ask {
    title: string;
    body: string;
    action: string;
    // Destructive: red action, focus starts on Cancel, and it always asks.
    danger?: boolean;
    // A device switch the user may turn off with "Don't ask again". Never set for a destructive ask.
    skip?: Switch;
}

// One confirmation at a time, in a modal <dialog>: Escape, the backdrop and Cancel all say no.
export function useConfirm(): [ReactNode, (ask: Ask) => Promise<boolean>] {
    const dialog = useRef<HTMLDialogElement>(null);
    const action = useRef<HTMLButtonElement>(null);
    const cancel = useRef<HTMLButtonElement>(null);
    const answer = useRef<(ok: boolean) => void>(() => {});
    const [ask, setAsk] = useState<Ask | null>(null);
    const [stop, setStop] = useState(false);
    const id = useId();

    useEffect(() => {
        if (!ask || dialog.current?.open) return;
        dialog.current?.showModal();
        (ask.danger ? cancel : action).current?.focus();
    }, [ask]);

    const confirm = (next: Ask) => {
        if (next.skip && !isOn(next.skip)) return Promise.resolve(true);
        setStop(false);
        setAsk(next);
        return new Promise<boolean>((resolve) => {
            answer.current = resolve;
        });
    };
    const finish = (ok: boolean) => {
        if (ok && stop && ask?.skip) setOn(ask.skip, false);
        answer.current(ok);
        answer.current = () => {};
        dialog.current?.close();
        setAsk(null);
    };

    const view = ask && (
        <dialog
            ref={dialog}
            aria-labelledby={`${id}-title`}
            aria-describedby={`${id}-body`}
            onClose={() => finish(false)}
            onClick={(e) => e.target === e.currentTarget && finish(false)}
            className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl border border-line bg-surface p-4 text-ink backdrop:bg-black/70"
        >
            <div className="grid grid-cols-1 gap-4">
                <h2 id={`${id}-title`} className={`${TITLE} break-words`}>
                    {ask.title}
                </h2>
                <p id={`${id}-body`} className="text-muted">
                    {ask.body}
                </p>
                {ask.skip && (
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 justify-self-start">
                        <input type="checkbox" checked={stop} onChange={(e) => setStop(e.target.checked)} className="size-4 accent-ink" />
                        Don&apos;t ask again
                    </label>
                )}
                <Button ref={action} tone={ask.danger ? "danger" : "primary"} onClick={() => finish(true)}>
                    {ask.action}
                </Button>
                <div className="flex justify-center">
                    <Button ref={cancel} tone="quiet" onClick={() => finish(false)}>
                        Cancel
                    </Button>
                </div>
            </div>
        </dialog>
    );
    return [view, confirm];
}
