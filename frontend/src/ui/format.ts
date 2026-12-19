// "Dec 17" this year, "Dec 17, 2025" otherwise.
export function day(ms: number): string {
    const d = new Date(ms);
    const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year });
}

export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
