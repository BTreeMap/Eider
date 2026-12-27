import { useAction as useKitAction } from "noiseless";
import { explain } from "../api.ts";
import { NoAnswer } from "../passkey.ts";

// Closed prompt needs no words.
const words = (e: unknown) => (e instanceof NoAnswer && e.closed ? undefined : explain(e));

export const useAction = () => useKitAction(words);
