import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

type Tone = "primary" | "quiet";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info";

export const INPUT =
    "min-h-11 rounded-lg border border-line bg-white/[0.03] px-3 text-ink placeholder:text-muted/60 outline-none transition-colors focus:border-white/30";

export function Button({ tone = "primary", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
    const tones: Record<Tone, string> = {
        primary: "bg-ink text-canvas hover:bg-ink/85 disabled:bg-white/20 disabled:text-muted",
        quiet: "text-muted hover:bg-white/5 hover:text-ink disabled:text-muted/50",
    };
    return (
        <button
            className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed ${FOCUS} ${tones[tone]} ${className}`}
            {...rest}
        />
    );
}

export function Field({ label, hint, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
    return (
        <label className="grid gap-1.5">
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
        <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 ${fresh ? "bg-success-bg" : "bg-white/[0.03]"}`}>
            <span className="font-mono text-sm break-all">{value}</span>
            <CopyButton text={value} />
        </div>
    );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <Button
            tone="quiet"
            aria-label={`${label} ${text}`}
            className={copied ? "text-success hover:text-success" : ""}
            onClick={async () => {
                await navigator.clipboard.writeText(text);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
            }}
        >
            {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
            <span>{copied ? "Copied" : label}</span>
        </Button>
    );
}
