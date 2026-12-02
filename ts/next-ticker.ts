/**
 * Prints the demo stock the next summoning takes (e2e's TICKER=next), or nothing when every one has filled.
 * Read-only; the summon workflow's record job uses it to know which round to film.
 *
 *   npx tsx ts/next-ticker.ts     # e.g. "EBAY"
 */
import { nextDemo } from "./demos.js";
import { publicClient } from "./env.js";

console.log((await nextDemo(publicClient()))?.ticker ?? "");
