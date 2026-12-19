export type Tone = "primary" | "quiet";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info";

export const INPUT =
    "min-h-11 rounded-lg border border-line bg-white/[0.03] px-3 text-ink placeholder:text-muted/60 outline-none transition-colors focus:border-white/30";

// Inputs edited in place inside a card: no box until focused.
export const INLINE = "min-w-0 rounded-md bg-transparent px-1 text-sm placeholder:text-muted/60 outline-none focus:bg-white/5";

export const TONES: Record<Tone, string> = {
    primary: "bg-ink text-canvas hover:bg-ink/85 disabled:bg-white/20 disabled:text-muted",
    quiet: "text-muted hover:bg-white/5 hover:text-ink disabled:text-muted/50",
};

// Shared by buttons and links that act like buttons.
export const buttonClass = (tone: Tone = "primary") =>
    `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed ${FOCUS} ${TONES[tone]}`;
