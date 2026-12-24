import { useEffect, useRef, useState } from "react";
import { Archive, AtSign, Download, Fingerprint, Globe, KeyRound, Laptop, LockOpen, Pencil, Plus, Smartphone, Trash2, type LucideIcon } from "lucide-react";
import { again } from "#kit/answers.ts";
import { IconButton } from "#kit/Button.tsx";
import { Choice } from "#kit/Choice.tsx";
import { InPlace } from "#kit/InPlace.tsx";
import { Menu, MenuItem } from "#kit/Menu.tsx";
import { Note } from "#kit/Note.tsx";
import { Tile } from "#kit/Tile.tsx";
import { Unread } from "#kit/Unread.tsx";
import { Unroll } from "#kit/Unroll.tsx";
import { useAnswer } from "#kit/useAnswer.ts";
import { useConfirm } from "#kit/useConfirm.tsx";
import { day } from "#kit/words.ts";
import { eider } from "../face.tsx";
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

const iconOf = (label: string) => (/ios|iphone|ipad|android|phone/i.test(label) ? Smartphone : /mac|windows|linux|laptop|desktop/i.test(label) ? Laptop : KeyRound);

function Passkeys({ vault }: { vault: Vault }) {
    const answer = useAnswer(PASSKEYS);
    const { value: passkeys, error: unread } = answer;
    const { busy, error, run } = useAction();
    const active = passkeys?.filter((c) => c.revoked_ms === null).length;
    const add = async () => {
        await session.addPasskey(vault.keys);
        await again(PASSKEYS);
    };
    return (
        <section className="group">
            <div className="line">
                <h2 className="grow">
                    <InPlace error={error ?? (passkeys && unread)}>
                        <span>Passkeys</span>
                    </InPlace>
                </h2>
                <span className="ends">
                    <IconButton label="Add passkey" icon={Plus} busy={busy} onClick={() => run(add)} />
                </span>
            </div>
            {answer.tag === "failed" ? (
                <Unread face={eider} busy={answer.busy}>
                    {answer.error}
                </Unread>
            ) : (
                <Unroll ready={passkeys !== undefined}>
                    <ul className="list">
                        {passkeys?.map((c) => (
                            <Row key={c.id} vault={vault} passkey={c} isOnly={active === 1} />
                        ))}
                    </ul>
                </Unroll>
            )}
            {active === 1 && <Note tone="warn">This is your only passkey. Add another.</Note>}
        </section>
    );
}

function Row({ vault, passkey: { id, label, created_ms, revoked_ms }, isOnly }: { vault: Vault; passkey: Passkey; isOnly: boolean }) {
    const { error, run } = useAction();
    const [renaming, setRenaming] = useState(false);
    const [question, confirm] = useConfirm();

    const change = (work: () => Promise<void>) =>
        run(async () => {
            await work();
            await again(PASSKEYS);
        });
    const remove = async () => {
        const ask = { tile: <Tile id={id} icon={iconOf(label)} large />, title: `Remove ${label}?`, body: "This passkey will no longer unlock your vault.", action: "Remove", danger: true };
        if (await confirm(ask)) void change(() => session.revokePasskey(vault.keys, id));
    };
    const rename = (typed: string) => {
        setRenaming(false);
        const to = typed.trim();
        if (to && to !== label) void change(() => session.renamePasskey(id, to));
    };
    return (
        <li className={revoked_ms === null ? "row" : "row off"}>
            <Tile id={id} icon={iconOf(label)} />
            <div className="what">
                {renaming ? <Name label={label} onDone={rename} /> : <span className="cut">{label}</span>}
                <InPlace error={error}>
                    <span className="soft">{revoked_ms === null ? day(created_ms) : `Removed ${day(revoked_ms)}`}</span>
                </InPlace>
            </div>
            {revoked_ms === null && (
                <span className="ends">
                    <Menu label={`More for ${label}`}>
                        <MenuItem icon={Pencil} onSelect={() => setRenaming(true)}>
                            Rename
                        </MenuItem>
                        {!isOnly && (
                            <MenuItem icon={Trash2} danger onSelect={remove}>
                                Remove
                            </MenuItem>
                        )}
                    </Menu>
                </span>
            )}
            {question}
        </li>
    );
}

function Name({ label, onDone }: { label: string; onDone: (to: string) => void }) {
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => field.current?.select(), []);
    return (
        <input
            ref={field}
            aria-label={`Name of passkey ${label}`}
            defaultValue={label}
            onBlur={(e) => onDone(e.target.value)}
            onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.value = label;
                if (e.key === "Escape" || e.key === "Enter") e.currentTarget.blur();
            }}
        />
    );
}

const SWITCHES: readonly { name: Switch; icon: LucideIcon; label: string; hint?: string }[] = [
    { name: "stay", icon: LockOpen, label: "Stay unlocked", hint: "For up to 30 days, anyone who uses this browser can open your vault." },
    { name: "prompt", icon: Fingerprint, label: "Ask for a passkey on open" },
    { name: "sites", icon: Globe, label: "Limit sites to domains", hint: "A pasted link becomes its domain, like github.com." },
    { name: "archive", icon: Archive, label: "Ask before archiving" },
];

// This browser only.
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
                    <div className="setting" title="Used for new aliases.">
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
    setTimeout(() => URL.revokeObjectURL(url), 1000); // Safari reads URL after click returned
}

function localDate() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
