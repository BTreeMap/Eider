import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { explain } from "../api.ts";

type Tone = "primary" | "quiet";

export function Button({ tone = "primary", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
    const tones: Record<Tone, string> = {
        primary: "bg-sea-600 text-white hover:bg-sea-700 disabled:bg-stone-400",
        quiet: "text-sea-700 hover:bg-sea-50 dark:text-sea-100 dark:hover:bg-sea-900 disabled:text-stone-400",
    };
    return (
        <button
            className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sea-500 disabled:cursor-not-allowed ${tones[tone]} ${className}`}
            {...rest}
        />
    );
}

export function Field({ label, hint, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
    return (
        <label className="grid gap-1.5">
            <span className="text-sm font-medium">{label}</span>
            <input
                className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 outline-none focus:border-sea-500 focus:ring-2 focus:ring-sea-100 dark:border-stone-700 dark:bg-stone-900 dark:focus:ring-sea-900"
                {...rest}
            />
            {hint && <span className="text-sm text-stone-500">{hint}</span>}
        </label>
    );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
    return (
        <section className={`rounded-xl border border-stone-200 bg-white p-5 dark:border-stone-800 dark:bg-stone-900 ${className}`}>
            {children}
        </section>
    );
}

export function Notice({ children, tone = "error" }: { children: ReactNode; tone?: "error" | "info" }) {
    const style =
        tone === "error"
            ? "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
            : "border-sea-100 bg-sea-50 text-sea-900 dark:border-sea-900 dark:bg-sea-900/40 dark:text-sea-100";
    return (
        <p role={tone === "error" ? "alert" : "status"} className={`rounded-lg border px-3 py-2 text-sm ${style}`}>
            {children}
        </p>
    );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <Button
            tone="quiet"
            aria-label={`${label} ${text}`}
            onClick={async () => {
                await navigator.clipboard.writeText(text);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
            }}
        >
            {copied ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
            <span>{copied ? "Copied" : label}</span>
        </Button>
    );
}

// Runs an async action, exposing busy and error state.
export function useAction() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        setError(null);
        try {
            await fn();
        } catch (e) {
            setError(explain(e));
        } finally {
            setBusy(false);
        }
    };
    return { busy, error, run };
}
