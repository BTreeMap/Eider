import { useEffect, useRef, useState } from "react";
import { Archive, AtSign, Download, Fingerprint, Globe, KeyRound, Laptop, LockOpen, Pencil, Plus, Smartphone, Trash2, type LucideIcon } from "lucide-react";
import { again } from "#kit/answers.ts";
import { IconButton } from "#kit/Button.tsx";
import { Choice } from "#kit/Choice.tsx";
import { Menu, MenuItem } from "#kit/Menu.tsx";
import { Note } from "#kit/Note.tsx";
import { Tile } from "#kit/Tile.tsx";
import { Unroll } from "#kit/Unroll.tsx";
import { useAnswer } from "#kit/useAnswer.ts";
import { useConfirm } from "#kit/useConfirm.tsx";
import { day } from "#kit/words.ts";
import { kept } from "../idb.ts";
import { aliasesCsv } from "../lib/export.ts";
import { forget, isOn, recall, remember, setOn, type Switch } from "../local.ts";
import { PASSKEYS, type Passkey } from "../passkeys.ts";
import * as session from "../session.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { useAction } from "./useAction.ts";

export function Settings({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    return (
        <>
            <Passkeys vault={vault} />
            <Browser vault={vault} snap={snap} />
            <button type="button" className="setting" onClick={() => download(`eider-aliases-${localDate()}.csv`, aliasesCsv(vault.getSnapshot().aliases))}>
                <Tile icon={Download} />
                <span className="grow">Export aliases</span>
            </button>
        </>
    );
}

const MAX_LABEL = 64; // MAX_LABEL_LEN in src/api/auth.rs

const iconOf = (label: string) => (/ios|iphone|ipad|android|phone/i.test(label) ? Smartphone : /mac|windows|linux|laptop|desktop/i.test(label) ? Laptop : KeyRound);

function Passkeys({ vault }: { vault: Vault }) {
    const { value: passkeys, error: unread } = useAnswer(PASSKEYS);
    const [renaming, setRenaming] = useState<string | null>(null);
    const { busy, error, run } = useAction();
    const [question, confirm] = useConfirm();

    const change = (work: () => Promise<void>) =>
        run(async () => {
            await work();
            await again(PASSKEYS);
        });
    const remove = async (c: Passkey) => {
        const ask = { tile: <Tile id={c.id} icon={iconOf(c.label)} large />, title: `Remove ${c.label}?`, body: "It never unlocks your vault again.", action: "Remove", danger: true };
        if (await confirm(ask)) void change(() => session.revokePasskey(vault.keys, c.id));
    };
    const rename = (c: Passkey, to: string) => {
        setRenaming(null);
        const label = to.trim();
        if (label && label !== c.label) void change(() => session.renamePasskey(c.id, label));
    };
    const active = passkeys?.filter((c) => c.revoked_ms === null).length;

    return (
        <section className="group">
            <div className="line">
                <h2 className="grow">Passkeys</h2>
                <span className="ends">
                    <IconButton label="Add passkey" icon={Plus} busy={busy} onClick={() => change(() => session.addPasskey(vault.keys))} />
                </span>
            </div>
            {(error ?? unread) && <Note>{error ?? unread}</Note>}
            {(passkeys || !unread) && (
                <Unroll ready={passkeys !== undefined}>
                    <ul className="list">
                        {passkeys?.map((c) => (
                            <li key={c.id} className={c.revoked_ms === null ? "row" : "row off"}>
                                <Tile id={c.id} icon={iconOf(c.label)} />
                                <div className="what">
                                    {renaming === c.id ? <Name label={c.label} onDone={(to) => rename(c, to)} /> : <span className="cut">{c.label}</span>}
                                    <span className="soft small">{c.revoked_ms === null ? day(c.created_ms) : `Removed ${day(c.revoked_ms)}`}</span>
                                </div>
                                {c.revoked_ms === null && (
                                    <span className="ends">
                                        <Menu label={`More for ${c.label}`}>
                                            <MenuItem icon={Pencil} onSelect={() => setRenaming(c.id)}>
                                                Rename
                                            </MenuItem>
                                            {active! > 1 && (
                                                <MenuItem icon={Trash2} danger onSelect={() => remove(c)}>
                                                    Remove
                                                </MenuItem>
            )}
                                        </Menu>
                                    </span>
            )}
                            </li>
                        ))}
                    </ul>
                </Unroll>
            )}
            {active === 1 && <Note tone="warn">This is your only passkey. Add another.</Note>}
            {question}
        </section>
    );
}

function Name({ label, onDone }: { label: string; onDone: (to: string) => void }) {
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => field.current?.select(), []);
    return (
        <input
            ref={field}
            aria-label={`Name of passkey ${label}`}
            maxLength={MAX_LABEL}
            defaultValue={label}
            onBlur={(e) => onDone(e.target.value)}
            onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.value = label;
                if (e.key === "Escape" || e.key === "Enter") e.currentTarget.blur();
            }}
        />
    );
}

const SWITCHES: readonly { name: Switch; icon: LucideIcon; label: string; hint: string }[] = [
    { name: "stay", icon: LockOpen, label: "Stay unlocked", hint: "Eider asks for a passkey again after 30 days, or once you lock it. Until then, anyone who uses this browser can open your vault." },
    { name: "prompt", icon: Fingerprint, label: "Ask for a passkey on open", hint: "When this is off, Eider waits until you press Unlock." },
    { name: "sites", icon: Globe, label: "Only web addresses as sites", hint: "Eider accepts addresses like github.com and shortens a pasted link to one." },
    { name: "archive", icon: Archive, label: "Ask before archiving", hint: "Eider says what archiving changes and waits for your answer." },
];

// Choices for this browser alone. Another one keeps its own.
function Browser({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    const [on, setAll] = useState(() => Object.fromEntries(SWITCHES.map(({ name }) => [name, isOn(name)])) as Record<Switch, boolean>);
    const pinKey = `pin.${vault.keys.userId}`;
    const [pin, setPin] = useState(() => recall(pinKey) ?? "");
    const accounts = [...snap.accounts.values()].filter((a) => !a.archived);
    const pinned = accounts.find((a) => a.username === pin);
    const toggle = (name: Switch) => {
        const next = !on[name];
        setOn(name, next);
        setAll({ ...on, [name]: next });
        if (name === "stay") void (next ? kept.put(vault.keys) : Promise.all([kept.clear(), vault.forget()]));
    };

    return (
        <section className="group">
            <h2>This browser</h2>
            <div className="list">
                {SWITCHES.map(({ name, icon, label, hint }) => (
                    <label key={name} className="setting" title={hint}>
                        <Tile icon={icon} />
                        <span className="grow">{label}</span>
                        <button type="button" role="switch" className="switch" aria-checked={on[name]} aria-label={label} aria-description={hint} onClick={() => toggle(name)} />
                    </label>
                ))}
                {accounts.length > 1 && (
                    <div className="setting" title="Eider selects this one when you create an alias.">
                        <Tile icon={AtSign} />
                        <span className="grow">Default account</span>
                        <Choice
                            label="Default account"
                            shown={pinned ? `${pinned.username}@duck.com` : "Last used"}
                            value={pinned?.username ?? ""}
                            onChange={(e) => {
                                setPin(e.target.value);
                                if (e.target.value) remember(pinKey, e.target.value);
                                else forget(pinKey);
                            }}
                        >
                            <option value="">Last used</option>
                            {accounts.map((a) => (
                                <option key={a.username} value={a.username}>
                                    {a.username}@duck.com
                                </option>
                            ))}
                        </Choice>
                    </div>
                )}
            </div>
        </section>
    );
}

function download(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); // Safari reads the URL after click returns
}

function localDate() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
