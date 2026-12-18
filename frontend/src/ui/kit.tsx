import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { buttonClass, FOCUS, INPUT, TONES, type Tone } from "./style.ts";

export function Button({ tone = "primary", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
    return <button className={`${buttonClass(tone)} ${className}`} {...rest} />;
}

// An action shown by its icon alone; label is for screen readers.
export function IconButton({ label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
    return <button aria-label={label} className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors ${FOCUS} ${TONES.quiet} ${className}`} {...rest} />;
}

export function Field({ label, hint, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
    return (
        <label className="grid grid-cols-1 gap-1.5">
            <span className="text-sm font-medium">{label}</span>
            <input className={INPUT} {...rest} />
            {hint && <span className="text-sm text-muted">{hint}</span>}
        </label>
    );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
    return <section className={`rounded-xl border border-line bg-surface p-5 ${className}`}>{children}</section>;
}

const NOTICE = {
    error: "bg-danger-bg text-danger",
    pending: "bg-pending-bg text-pending",
    info: "bg-info-bg text-info",
} as const;

export function Notice({ children, tone = "error" }: { children: ReactNode; tone?: keyof typeof NOTICE }) {
    return (
        <p role={tone === "error" ? "alert" : "status"} className={`rounded-lg px-3 py-2 text-sm ${NOTICE[tone]}`}>
            {children}
        </p>
    );
}

export function Address({ value, fresh = false }: { value: string; fresh?: boolean }) {
    return (
        <div className={`flex items-center gap-2 rounded-lg py-1 pr-1 pl-3 ${fresh ? "bg-success-bg" : "bg-white/[0.03]"}`}>
            <span className="min-w-0 flex-1 truncate font-mono text-sm" title={value}>
                {value}
            </span>
            <CopyButton text={value} />
        </div>
    );
}

export function CopyButton({ text }: { text: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <IconButton
            label={copied ? "Copied" : `Copy ${text}`}
            className={copied ? "text-success hover:text-success" : ""}
            onClick={async () => {
                await navigator.clipboard.writeText(text);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
            }}
        >
            {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        </IconButton>
    );
}
