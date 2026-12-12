/**
 * The guard's pure decisions, kept apart from its chain and network calls so they can be tested
 * (ts/test/guard.test.ts): what price and confidence it posts for a stock, and whether a stock's market
 * state needs a write, a heartbeat or nothing.
 */

import type { GuardPolicy } from "@fabrknt/market-state";

/** The market the guard writes: Nasdaq halts synced, the core session (not the first 15 or last 25 minutes). */
export const GUARD_POLICY: GuardPolicy = { market: { haltSync: true, issuerSync: false, badPrintBandBps: 0, session: "core-hours", maxStateAgeSeconds: 300 } };

/** The guard posts prices with 5 decimals (expo -5), as GuardPriceFeed reads them. */
export const PRICE_EXPO = -5;
/** Rounds refuse a price whose confidence is wider than this (SummonRound's maxConfBps on testnet). */
export const ROUND_MAX_CONF_BPS = 50;

export interface Quote {
  last: number;
  halfSpread?: number;
  source: string;
}

type Meta = { universe: { name: string }[] };
type Ctx = { oraclePx: string; impactPxs?: string[] | null };

/**
 * A stock's quote from one HIP-3 dex's metaAndAssetCtxs: its oracle price, and half the impact spread as
 * the confidence when the book gives a sane one (bid > 0, ask >= bid). Throws when the market is missing
 * or its price is unusable, so the guard writes nothing and rounds fail closed.
 */
export function quoteFromCtxs(dex: string, symbol: string, meta: Meta, ctxs: Ctx[]): Quote {
  const i = meta.universe.findIndex((a) => a.name === `${dex}:${symbol}`);
  const ctx = ctxs[i];
  const last = Number(ctx?.oraclePx);
  if (i < 0 || !Number.isFinite(last) || last <= 0) throw new Error(`no usable oracle price for ${dex}:${symbol}`);
  const [bid, ask] = (ctx!.impactPxs ?? []).map(Number);
  const halfSpread = bid !== undefined && ask !== undefined && ask >= bid && bid > 0 ? (ask - bid) / 2 : undefined;
  return { last, halfSpread, source: `Hyperliquid HIP-3 ${dex}:${symbol} oracle` };
}

/** The price and confidence the guard posts (expo -5). No published spread: 10 bp, under the rounds' 50 bp limit. */
export function feedArgs(q: Quote): { price: bigint; conf: bigint } {
  const price = BigInt(Math.round(q.last * 1e5));
  const conf = q.halfSpread !== undefined ? BigInt(Math.round(q.halfSpread * 1e5)) : price / 1000n;
  return { price, conf };
}

/** Confidence as basis points of the price, rounded up, exactly as a round compares it with its maxConfBps (hl-price-guard PythRef). */
export function confBps(price: bigint, conf: bigint): number {
  return Number((conf * 10_000n + price - 1n) / price);
}

/** Whether a round would take this price: its confidence is within ROUND_MAX_CONF_BPS (PythConfTooWide otherwise). */
export function roundAccepts(price: bigint, conf: bigint, maxConfBps = ROUND_MAX_CONF_BPS): boolean {
  return confBps(price, conf) <= maxConfBps;
}

export interface OnChainState {
  halted: boolean;
  reason: number;
  resumeAfter: bigint;
  updatedAt: bigint;
}
export interface WantedState {
  halted: boolean;
  reason: number;
  resumeAfter: number;
}

/**
 * What the guard does for one stock this tick: "set" a changed state, "heartbeat" an unchanged open one
 * whose last write nears the rounds' age limit, or "none". A halted or closed stock that is already
 * recorded so (or was never written) gets nothing: a stale state reads as closed, which is what it is.
 */
export function stateWrite(cur: OnChainState, want: WantedState, now: number, heartbeatSeconds: number): "set" | "heartbeat" | "none" {
  const same = cur.halted === want.halted && cur.reason === want.reason && cur.resumeAfter === BigInt(want.resumeAfter);
  if (want.halted && (same || cur.updatedAt === 0n)) return "none";
  if (!same) return "set";
  return now - Number(cur.updatedAt) >= heartbeatSeconds ? "heartbeat" : "none";
}
