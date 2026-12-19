export type Tone = "primary" | "quiet" | "danger";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info";

// Body text is set once on <body>: 16px on phones (iOS zooms into smaller inputs), 14px from sm up.
export const TITLE = "text-lg/7 font-medium tracking-tight";
// Commit Mono matches Inter's x-height (0.54 vs 0.55 em), so it takes the body size.
export const MONO = "font-mono";

// Card rows are one control tall, so text rows and control rows keep the same rhythm.
export const ROW = "flex min-h-9 items-center gap-2";

const BOX = "min-h-11 rounded-lg border border-line bg-white/[0.03] transition-colors";
export const INPUT = `${BOX} truncate px-4 placeholder:text-muted/60 outline-none focus:border-white/30`;
export const INPUT_GROUP = `${BOX} flex items-center focus-within:border-white/30`;

// Edited in place inside a card: no box until hovered or focused. The negative margin keeps its text on the card's text edge.
export const INLINE =
    "-mx-2 min-h-9 min-w-0 rounded-md bg-transparent px-2 py-1.5 placeholder:text-muted/60 outline-none transition-colors hover:bg-white/[0.03] focus:bg-white/5";

export const TONES: Record<Tone, string> = {
    primary: "bg-ink text-canvas hover:bg-ink/85 disabled:bg-white/20 disabled:text-muted",
    quiet: "text-muted hover:bg-white/5 hover:text-ink disabled:text-muted/50",
    danger: "bg-danger text-canvas hover:bg-danger/85 disabled:bg-white/20 disabled:text-muted",
};

// Shared by buttons and links that act like buttons.
export const buttonClass = (tone: Tone = "primary") =>
    `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 font-medium transition-colors disabled:cursor-not-allowed ${FOCUS} ${TONES[tone]}`;

// Controls that end a card row are pulled out by their own padding, so their text or icon sits on the card's text edge.
// The negative margin cancels the button's own px-4, so its text ends on the card's text edge.
export const ROW_ACTION = "min-h-9 shrink-0 -mr-4";
export const ROW_ICON = "-mr-2.5";
