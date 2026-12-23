// Screens may name an alias and browser history outlives locked vault: history holds positions only.
export interface Trail<V> {
    readonly views: readonly V[];
    readonly at: number;
}

export const start = <V>(view: V): Trail<V> => ({ views: [view], at: 0 });

export const shown = <V>({ views, at }: Trail<V>): V => views[at];

export const open = <V>({ views, at }: Trail<V>, view: V): Trail<V> => ({ views: [...views.slice(0, at + 1), view], at: at + 1 });

export const amend = <V>({ views, at }: Trail<V>, view: V): Trail<V> => ({ views: views.with(at, view), at });

// Position from before reload or lock has no screen: nearest one shows.
export const move = <V>({ views }: Trail<V>, to: unknown): Trail<V> => ({ views, at: typeof to === "number" ? Math.max(0, Math.min(to, views.length - 1)) : 0 });
