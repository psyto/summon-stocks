/** The deployment's demo stocks, and which one the next summoning takes. Shared by e2e and next-ticker. */
import type { Hex } from "viem";
import { STATES, roundAbi, summonFactoryAbi } from "./abi.js";
import { deployment, type publicClient } from "./env.js";
import { hip3Markets } from "./hip3.js";

export type DemoStock = { ticker: string; symbol: string; address: Hex; priceId: Hex };

export const d0 = deployment() as ReturnType<typeof deployment> & { demoStocks?: DemoStock[] };
export const demos: DemoStock[] = d0.demoStocks ?? [{ ticker: "GME", symbol: "sGME", address: d0.stock, priceId: d0.priceId }];

/**
 * TICKER=next: the first demo stock, in the deployment's order, that has never filled and that the guard can
 * price (a HIP-3 market). A filled stock is live and the factory opens no second round for it (TokenLive), so
 * each summoning day takes the next stock that has not been summoned; undefined when none is left.
 */
export async function nextDemo(pc: ReturnType<typeof publicClient>): Promise<DemoStock | undefined> {
  const hl = await hip3Markets();
  for (const s of demos) {
    if (!hl.has(s.ticker)) continue;
    const r = await pc.readContract({ address: d0.factory, abi: summonFactoryAbi, functionName: "latestRound", args: [s.address] });
    if (r === "0x0000000000000000000000000000000000000000") return s;
    if (STATES[await pc.readContract({ address: r, abi: roundAbi, functionName: "state" })] !== "Filled") return s;
  }
  return undefined;
}
