/**
 * The guard's decisions (ts/quote.ts) and the halts feed it reads (@fabrknt/market-state), with no chain
 * and no network: the price and confidence it posts, whether a round would take them, and what it writes
 * for a stock's market state.
 *   npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { GUARD_FEED_MAX_AGE_SECONDS, marketStateFor, parseNasdaqFeed } from "@fabrknt/market-state";
import { confBps, feedArgs, GUARD_POLICY, quoteFromCtxs, roundAccepts, stateWrite, type OnChainState } from "../quote.js";

const meta = { universe: [{ name: "xyz:EBAY" }, { name: "para:SMCI" }, { name: "xyz:NOBOOK" }, { name: "xyz:DEAD" }] };
const ctxs = [
  { oraclePx: "109.06", impactPxs: ["108.95", "109.17"] },
  { oraclePx: "23.755", impactPxs: ["23.5639", "23.9461"] },
  { oraclePx: "50", impactPxs: null },
  { oraclePx: "0" },
];

test("a quote is the oracle price, with half the impact spread as its confidence", () => {
  const q = quoteFromCtxs("xyz", "EBAY", meta, ctxs);
  assert.equal(q.last, 109.06);
  assert.ok(Math.abs(q.halfSpread! - 0.11) < 1e-9);
  assert.match(q.source, /xyz:EBAY/);
});

test("a book with no impact prices, or a crossed or zero one, gives no spread", () => {
  assert.equal(quoteFromCtxs("xyz", "NOBOOK", meta, ctxs).halfSpread, undefined);
  const crossed = [{ oraclePx: "10", impactPxs: ["10.2", "10.1"] }];
  assert.equal(quoteFromCtxs("d", "X", { universe: [{ name: "d:X" }] }, crossed).halfSpread, undefined);
  const zeroBid = [{ oraclePx: "10", impactPxs: ["0", "10.1"] }];
  assert.equal(quoteFromCtxs("d", "X", { universe: [{ name: "d:X" }] }, zeroBid).halfSpread, undefined);
});

test("no market, or no usable price, throws: the guard then posts nothing and rounds fail closed", () => {
  assert.throws(() => quoteFromCtxs("xyz", "IBM", meta, ctxs), /no usable oracle price for xyz:IBM/);
  assert.throws(() => quoteFromCtxs("xyz", "DEAD", meta, ctxs), /no usable oracle price/);
  assert.throws(() => quoteFromCtxs("d", "X", { universe: [{ name: "d:X" }] }, [{ oraclePx: "not a number" }]), /no usable oracle price/);
  // the dex prefix must match: another dex's listing of the same ticker is not this one
  assert.throws(() => quoteFromCtxs("para", "EBAY", meta, ctxs), /no usable oracle price/);
});

test("prices are posted with 5 decimals; with no spread the confidence is 10 bp", () => {
  assert.deepEqual(feedArgs({ last: 109.06, halfSpread: 0.11, source: "" }), { price: 10_906_000n, conf: 11_000n });
  assert.deepEqual(feedArgs({ last: 50, source: "" }), { price: 5_000_000n, conf: 5_000n });
  assert.equal(confBps(5_000_000n, 5_000n), 10);
});

test("confidence rounds up like the round does, so 50.01 bp is refused", () => {
  assert.equal(confBps(1_000_000n, 5_000n), 50);
  assert.equal(roundAccepts(1_000_000n, 5_000n), true);
  assert.equal(confBps(1_000_000n, 5_001n), 51);
  assert.equal(roundAccepts(1_000_000n, 5_001n), false);
});

test("12-08: EBAY's book (about 10 bp) is taken; 12-10: SMCI's (about 80 bp) is refused, as it was on chain", () => {
  const ebay = feedArgs(quoteFromCtxs("xyz", "EBAY", meta, ctxs));
  assert.equal(confBps(ebay.price, ebay.conf), 11);
  assert.equal(roundAccepts(ebay.price, ebay.conf), true);
  // the guard posted SMCI $23.755 ±0.1911 at 15:00:23Z on 12-10; startAuction reverted with PythConfTooWide
  const smci = feedArgs(quoteFromCtxs("para", "SMCI", meta, ctxs));
  assert.deepEqual(smci, { price: 2_375_500n, conf: 19_110n });
  assert.equal(confBps(smci.price, smci.conf), 81);
  assert.equal(roundAccepts(smci.price, smci.conf), false);
});

const open: OnChainState = { halted: false, reason: 0, resumeAfter: 0n, updatedAt: 1_000n };

test("an open stock already recorded open gets a heartbeat only when its last write nears the age limit", () => {
  const want = { halted: false, reason: 0, resumeAfter: 0 };
  assert.equal(stateWrite(open, want, 1_000 + 239, 240), "none");
  assert.equal(stateWrite(open, want, 1_000 + 240, 240), "heartbeat");
});

test("a change of state is written at once, whichever way it goes", () => {
  assert.equal(stateWrite(open, { halted: true, reason: 2, resumeAfter: 0 }, 1_001, 240), "set");
  const halted: OnChainState = { halted: true, reason: 2, resumeAfter: 0n, updatedAt: 1_000n };
  assert.equal(stateWrite(halted, { halted: false, reason: 0, resumeAfter: 0 }, 1_001, 240), "set");
  // the same halt with a new resumption time is a change too
  assert.equal(stateWrite(halted, { halted: true, reason: 2, resumeAfter: 5_000 }, 1_001, 240), "set");
});

test("a halted or closed stock already recorded so, or never written, gets nothing: stale reads as closed", () => {
  const halted: OnChainState = { halted: true, reason: 2, resumeAfter: 0n, updatedAt: 1_000n };
  assert.equal(stateWrite(halted, { halted: true, reason: 2, resumeAfter: 0 }, 1_000_000, 240), "none");
  const never: OnChainState = { halted: false, reason: 0, resumeAfter: 0n, updatedAt: 0n };
  assert.equal(stateWrite(never, { halted: true, reason: 1, resumeAfter: 0 }, 1_000, 240), "none");
});

/** A Nasdaq Trader trade-halts RSS document with these rows, published at `pub`. */
function feed(pub: string, rows: { symbol: string; market?: string; reason?: string; date: string; time: string }[]): string {
  const items = rows
    .map(
      (r) => `<item><title>${r.symbol}</title><ndaq:HaltDate>${r.date}</ndaq:HaltDate><ndaq:HaltTime>${r.time}</ndaq:HaltTime>` +
        `<ndaq:IssueSymbol>${r.symbol}</ndaq:IssueSymbol><ndaq:IssueName>x</ndaq:IssueName><ndaq:Market>${r.market ?? "NASDAQ"}</ndaq:Market>` +
        `<ndaq:ReasonCode>${r.reason ?? "T1"}</ndaq:ReasonCode><ndaq:ResumptionDate></ndaq:ResumptionDate><ndaq:ResumptionTradeTime></ndaq:ResumptionTradeTime></item>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:ndaq="http://www.nasdaqtrader.com/"><channel>` +
    `<title>NASDAQTrader.com</title><pubDate>${pub}</pubDate><ndaq:numItems>${rows.length}</ndaq:numItems>${items}</channel></rss>`;
}

// 12-03, 10:05 New York: inside the core session (after the first 15 minutes)
const at1203 = Date.parse("2026-12-03T15:05:00Z") / 1000;
const pub1203 = "Thu, 03 Dec 2026 15:04:30 GMT";
const stateAt = (xml: string, ticker: string, now = at1203) => {
  const f = parseNasdaqFeed(xml);
  return marketStateFor(GUARD_POLICY, ticker, now, { halts: f.halts, fetchedAt: f.publishedAt }, GUARD_FEED_MAX_AGE_SECONDS);
};

test("12-03 regression: a halt of KCA= (another company's units) no longer stops EBAY", () => {
  const xml = feed(pub1203, [{ symbol: "KCA=", market: "NYSE", reason: "T12", date: "12/03/2026", time: "09:45:00" }]);
  assert.doesNotThrow(() => parseNasdaqFeed(xml));
  assert.equal(stateAt(xml, "EBAY").halted, false);
  assert.equal(stateAt(xml, "SMCI").halted, false);
});

test("a halt of the stock itself stops it, and only it", () => {
  const xml = feed(pub1203, [{ symbol: "EBAY", date: "12/03/2026", time: "10:01:00" }]);
  assert.equal(stateAt(xml, "EBAY").halted, true);
  assert.equal(stateAt(xml, "SMCI").halted, false);
});

test("a market-wide circuit breaker stops every stock", () => {
  const xml = feed(pub1203, [{ symbol: "MWC1", reason: "MWC1", date: "12/03/2026", time: "10:02:00" }]);
  assert.equal(stateAt(xml, "EBAY").halted, true);
  assert.equal(stateAt(xml, "IBM").halted, true);
});

test("the guard's session is closed in the first 15 minutes and on a weekend, open at 10:05", () => {
  const quiet = feed(pub1203, []);
  assert.equal(stateAt(quiet, "EBAY").halted, false);
  assert.equal(stateAt(quiet, "EBAY", Date.parse("2026-12-03T14:40:00Z") / 1000).halted, true); // 09:40
  const sat = Date.parse("2026-12-05T16:00:00Z") / 1000;
  assert.equal(stateAt(feed("Sat, 05 Dec 2026 15:59:30 GMT", []), "EBAY", sat).halted, true);
});

test("a feed that is cut off, or says it has more rows than it does, is refused whole", () => {
  const xml = feed(pub1203, [{ symbol: "EBAY", date: "12/03/2026", time: "10:01:00" }]);
  assert.throws(() => parseNasdaqFeed(xml.slice(0, xml.length - 30)));
  assert.throws(() => parseNasdaqFeed(xml.replace("<ndaq:numItems>1<", "<ndaq:numItems>2<")));
});
