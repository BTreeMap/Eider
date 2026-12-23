import { Tile } from "#kit/Tile.tsx";
import type { Alias } from "../lib/vault.ts";
import { nameOf } from "./names.ts";

export const AliasTile = ({ alias, large }: { alias: Alias; large?: boolean }) => <Tile id={nameOf(alias)} large={large} />;
