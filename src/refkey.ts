// The key under which the engine reports a name for a stored face or edge reference that had none.
import type { V3 } from "./model.ts";

export const refKey = (sig: { c?: V3; n?: V3; m?: V3; d?: V3; len?: number }): string => JSON.stringify(sig.c ? ["f", sig.c, sig.n] : ["e", sig.m, sig.d, sig.len]);
