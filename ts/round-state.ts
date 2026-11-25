/**
 * Prints the state of a demo stock's latest round ("none" if it never had one) and whether the guard can price
 * it (a HIP-3 market). Read-only.
 *
 *   TICKER=EBAY npx tsx ts/round-state.ts     # e.g. "Filled hip3=true"
 */
import { STATES, roundAbi, summonFactoryAbi } from "./abi.js";
import { deployment, publicClient } from "./env.js";
import { hip3Markets } from "./hip3.js";

const pc = publicClient();
const d = deployment() as ReturnType<typeof deployment> & { demoStocks: { ticker: string; address: `0x${string}` }[] };
const ticker = process.env.TICKER ?? "GME";
const s = d.demoStocks.find((x) => x.ticker === ticker);
if (!s) throw new Error(`No demo stock for TICKER=${ticker}`);
const r = await pc.readContract({ address: d.factory, abi: summonFactoryAbi, functionName: "latestRound", args: [s.address] });
const state = r === "0x0000000000000000000000000000000000000000" ? "none" : STATES[await pc.readContract({ address: r, abi: roundAbi, functionName: "state" })];
console.log(`${state} hip3=${(await hip3Markets()).has(ticker)}`);
