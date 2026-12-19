import { useId, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type InputHTMLAttributes, type ReactNode } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { buttonClass, FOCUS, INPUT, INPUT_GROUP, MONO, TONES, type Tone } from "./style.ts";

export function Button({ tone = "primary", className = "", ...rest }: ComponentProps<"button"> & { tone?: Tone }) {
    return <button className={`${buttonClass(tone)} ${className}`} {...rest} />;
}

// An action shown by its icon alone; label is for screen readers, title the pointer's tooltip.
export function IconButton({ label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
    return <button aria-label={label} title={label} className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors ${FOCUS} ${TONES.quiet} ${className}`} {...rest} />;
}

// An on/off control; give it a <label htmlFor> naming the setting.
export function Switch({ on, onChange, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> & { on: boolean; onChange: (on: boolean) => void }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            onClick={() => onChange(!on)}
            className={`inline-flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? "bg-ink" : "bg-white/15"} ${FOCUS}`}
            {...rest}
        >
            <span className={`size-5 rounded-full motion-safe:transition-transform ${on ? "translate-x-4 bg-canvas" : "bg-ink/80"}`} />
        </button>
    );
}

// Content kept off the first screen, such as archived items, behind a quiet toggle.
// It starts open when there is nothing else to show.
export function Disclosure({ label, initiallyOpen, children }: { label: string; initiallyOpen: boolean; children: ReactNode }) {
    const [open, setOpen] = useState(initiallyOpen);
    const id = useId();
    return (
        <>
            <div className="flex justify-center">
                <Button tone="quiet" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
                    {label}
                    <ChevronDown size={16} className={`motion-safe:transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                </Button>
            </div>
            {open && (
                <div id={id} className="grid grid-cols-1 gap-4">
                    {children}
                </div>
            )}
        </>
    );
}

// A suffix is fixed text inside the box after what the user types, such as "@duck.com".
export function Field({ label, hint, error, suffix, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string; suffix?: string }) {
    const id = useId();
    const ref = useRef<HTMLInputElement>(null);
    const note = error ?? hint;
    const described = [suffix && `${id}-suffix`, note && `${id}-note`].filter(Boolean).join(" ") || undefined;
    const input = (className: string) => <input ref={ref} id={id} className={className} aria-invalid={error ? true : undefined} aria-describedby={described} {...rest} />;
    return (
        <div className="grid grid-cols-1 gap-2">
            <label htmlFor={id} className="justify-self-start font-medium">
                {label}
            </label>
            {suffix ? (
                // A click anywhere in the box, the suffix included, lands in the input.
                <div
                    className={`cursor-text ${INPUT_GROUP}`}
                    onMouseDown={(e) => {
                        if (e.target === ref.current) return;
                        e.preventDefault();
                        ref.current?.focus();
                    }}
                >
                    {input("min-w-0 flex-1 self-stretch bg-transparent pl-4 placeholder:text-muted/60 outline-none")}
                    <span id={`${id}-suffix`} className="shrink-0 pr-4 pl-0.5 text-muted">
                        {suffix}
                    </span>
                </div>
            ) : (
                input(INPUT)
            )}
            {note && (
                <span id={`${id}-note`} className={error ? "text-danger" : "text-muted"}>
                    {note}
                </span>
            )}
        </div>
    );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
    return <section className={`rounded-xl border border-line bg-surface p-4 ${className}`}>{children}</section>;
}

const NOTICE = {
    error: "bg-danger-bg text-danger",
    pending: "bg-pending-bg text-pending",
    info: "bg-info-bg text-info",
} as const;

export function Notice({ children, tone = "error", className = "" }: { children: ReactNode; tone?: keyof typeof NOTICE; className?: string }) {
    return (
        <p role={tone === "error" ? "alert" : "status"} className={`rounded-lg px-4 py-2.5 ${NOTICE[tone]} ${className}`}>
            {children}
        </p>
    );
}

export function Address({ value, fresh = false }: { value: string; fresh?: boolean }) {
    return (
        <div className={`flex min-h-11 items-center gap-2 rounded-lg py-1 pr-1 pl-4 ${fresh ? "bg-success-bg" : "bg-white/[0.03]"}`}>
            <span className={`min-w-0 flex-1 truncate ${MONO}`} title={value}>
                {value}
            </span>
            <CopyButton text={value} />
        </div>
    );
}

export function CopyButton({ text, className = "" }: { text: string; className?: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <IconButton
            label={copied ? "Copied" : `Copy ${text}`}
            className={`${copied ? "text-success hover:text-success" : ""} ${className}`}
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
