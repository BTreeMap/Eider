// The screens opened so far, and which one shows. The browser's history holds only positions in this trail:
// a screen may name an alias, and history outlives a locked vault.
export interface Trail<V> {
    readonly views: readonly V[];
    readonly at: number;
}

export const start = <V>(view: V): Trail<V> => ({ views: [view], at: 0 });

export const shown = <V>({ views, at }: Trail<V>): V => views[at];

export const open = <V>({ views, at }: Trail<V>, view: V): Trail<V> => ({ views: [...views.slice(0, at + 1), view], at: at + 1 });

// The same screen, looking different when the user comes back to it.
export const amend = <V>({ views, at }: Trail<V>, view: V): Trail<V> => ({ views: views.with(at, view), at });

// A position from before a reload or a lock has no screen here: the nearest one shows.
export const move = <V>({ views }: Trail<V>, to: unknown): Trail<V> => ({ views, at: typeof to === "number" ? Math.max(0, Math.min(to, views.length - 1)) : 0 });
