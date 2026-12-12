/**
 * The other pure parts the scripts, the guard and the page share, with no chain and no network:
 * which HIP-3 dex lists a stock, how a revert is read back to a person, and when summonings are.
 *   npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeErrorResult, type Hex } from "viem";
import { errorsAbi, refusal } from "../errors.js";
import { hip3Markets } from "../hip3.js";
import { inSummoning, nextSummoning, summoningLabel, SUMMON_WINDOW_SECONDS } from "../schedule.js";

// ------------------------------------------------------------------ HIP-3 markets

type Ctx = { openInterest: string; oraclePx: string; dayNtlVlm: string };
/** A fake Hyperliquid info API: these dexes, each with its markets. */
function fakeHl(dexes: Record<string, { name: string; isDelisted?: boolean; ctx: Ctx }[]>, nulls = true): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.type === "perpDexs") return Response.json([...(nulls ? [null] : []), ...Object.keys(dexes).map((name) => ({ name }))]);
    const m = dexes[body.dex]!;
    return Response.json([{ universe: m.map(({ name, isDelisted }) => ({ name, isDelisted })) }, m.map((x) => x.ctx)]);
  }) as typeof fetch;
}
const ctx = (oi: number, px: number, vol = 0): Ctx => ({ openInterest: String(oi), oraclePx: String(px), dayNtlVlm: String(vol) });

test("when two dexes list a stock, the one with more open interest (in USD) wins", async () => {
  const m = await hip3Markets(
    fakeHl({
      xyz: [{ name: "xyz:EBAY", ctx: ctx(1_000, 109) }],
      para: [{ name: "para:EBAY", ctx: ctx(2_000, 50) }, { name: "para:SMCI", ctx: ctx(10, 23.7) }],
    }),
  );
  assert.equal(m.get("EBAY")?.dex, "xyz"); // 109,000 USD against 100,000
  assert.equal(m.get("EBAY")?.oiUsd, 109_000);
  assert.equal(m.get("SMCI")?.dex, "para");
});

test("delisted markets and unreadable numbers are left out", async () => {
  const m = await hip3Markets(
    fakeHl({
      xyz: [
        { name: "xyz:OLD", isDelisted: true, ctx: ctx(1_000, 10) },
        { name: "xyz:BAD", ctx: { openInterest: "x", oraclePx: "10", dayNtlVlm: "0" } },
        { name: "xyz:OK", ctx: ctx(1, 10, 500) },
      ],
    }),
  );
  assert.deepEqual([...m.keys()], ["OK"]);
  assert.equal(m.get("OK")?.volume24hUsd, 500);
});

test("an info API error throws, so nothing is read as 'no market'", async () => {
  const down = (async () => new Response("busy", { status: 429 })) as typeof fetch;
  await assert.rejects(hip3Markets(down), /hyperliquid info 429/);
});

// ------------------------------------------------------------------ reverts, as people read them

/** A viem-shaped error carrying revert data, as a wallet or a simulation throws it. */
const reverted = (data: Hex) => ({ message: "execution reverted", walk: (fn: (x: unknown) => boolean) => (fn({ data }) ? { data } : null) });

test("a round's revert reads as its own error and arguments", () => {
  const id = `0x${"ab".repeat(32)}` as Hex;
  const data = encodeErrorResult({ abi: errorsAbi, errorName: "PythConfTooWide", args: [id, 81n, 50n] });
  assert.equal(data.slice(0, 10), "0x34de05ea"); // the selector seen on 12-10
  assert.equal(refusal(reverted(data)), `PythConfTooWide(${id}, 81, 50)`);
  assert.equal(refusal(reverted(encodeErrorResult({ abi: errorsAbi, errorName: "MarketHalted", args: [5] }))), "MarketHalted(5)");
});

test("a revert wrapped by the pool manager is unwrapped to the hook's own error", () => {
  const inner = encodeErrorResult({ abi: errorsAbi, errorName: "MarketHalted", args: [2] });
  const wrapped = encodeErrorResult({
    abi: errorsAbi,
    errorName: "WrappedError",
    args: ["0x0000000000000000000000000000000000000001", "0x575e24b4", inner, "0x"],
  });
  assert.equal(refusal(reverted(wrapped)), "MarketHalted(2)");
});

test("an unknown revert shows its selector; a wallet error shows its first line", () => {
  assert.equal(refusal(reverted("0x12345678")), "revert 0x12345678");
  assert.equal(refusal(new Error("User rejected the request.\nDetails: ...")), "User rejected the request.");
});

// ------------------------------------------------------------------ summoning days

const t = (iso: string) => Date.parse(iso) / 1000;

test("a summoning is Tue/Thu at 10:00 New York, in winter (15:00 UTC) and in summer (14:00 UTC)", () => {
  assert.deepEqual(inSummoning(t("2026-12-08T15:00:00Z")), { start: t("2026-12-08T15:00:00Z"), end: t("2026-12-08T15:30:00Z") });
  assert.equal(inSummoning(t("2026-07-07T14:10:00Z"))?.start, t("2026-07-07T14:00:00Z"));
  assert.equal(SUMMON_WINDOW_SECONDS, 1800);
});

test("the window is 10:00 up to, not including, 10:30; other days have none", () => {
  assert.equal(inSummoning(t("2026-12-08T14:59:59Z")), undefined);
  assert.notEqual(inSummoning(t("2026-12-08T15:29:59Z")), undefined);
  assert.equal(inSummoning(t("2026-12-08T15:30:00Z")), undefined);
  assert.equal(inSummoning(t("2026-12-09T15:05:00Z")), undefined); // a Wednesday
});

test("the next summoning after a Thursday's window is the next Tuesday", () => {
  assert.equal(nextSummoning(t("2026-12-10T16:00:00Z")), t("2026-12-15T15:00:00Z"));
  assert.equal(nextSummoning(t("2026-12-12T09:00:00Z")), t("2026-12-15T15:00:00Z")); // a Saturday
  assert.equal(nextSummoning(t("2026-12-15T15:10:00Z")), t("2026-12-15T15:00:00Z")); // inside it: the current one
});

test("across the switch to winter time, the summoning stays at 10:00 New York", () => {
  // daylight saving ends Sun 2026-11-01: Thu 10-29 is 14:00 UTC, Tue 11-03 is 15:00 UTC
  assert.equal(nextSummoning(t("2026-10-29T13:00:00Z")), t("2026-10-29T14:00:00Z"));
  assert.equal(nextSummoning(t("2026-10-30T12:00:00Z")), t("2026-11-03T15:00:00Z"));
});

test("Thanksgiving (Thu 11-26) is skipped; the label says the day and the New York time", () => {
  assert.equal(nextSummoning(t("2026-11-25T12:00:00Z")), t("2026-12-01T15:00:00Z"));
  assert.equal(summoningLabel(t("2026-12-15T15:00:00Z")), "Tue, Dec 15, 10:00 ET");
});
