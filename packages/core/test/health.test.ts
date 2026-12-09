import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { equity, exposure, positions, type RawAccount } from "../src/account.ts";
import { bucketHealth, eyes, health, maintenance } from "../src/health.ts";

const dir = join(import.meta.dir, "fixtures/accounts");
const fixtures = readdirSync(dir).map((f) => ({ name: f, account: require(join(dir, f)) as RawAccount }));
const byName = (prefix: string) => fixtures.find((f) => f.name.startsWith(prefix))!.account;

describe("health on recorded accounts", () => {
  test.each(fixtures.map((f) => [f.name, f.account] as const))("%s stays in range and names its worst bucket", (_, a) => {
    const h = health(a);
    expect(h.bps).toBeGreaterThanOrEqual(0);
    expect(h.bps).toBeLessThanOrEqual(10_000);
    if (positions(a).length > 0) expect(h.worst).not.toBeNull();
    expect(equity(a)).toBeGreaterThan(0);
  });

  // The buffer (account value minus maintenance) is what health reads. Feeding it through the docs' liquidation price
  // formula reproduces Hyperliquid's own price within 0.01% for over 95% of positions; the rest, within 2%, sit on
  // assets whose maintenance rate is not 1/(2 x maxLeverage), which skews only the formula's (1 - mmr x side).
  test("cross: the buffer health reads reproduces Hyperliquid's liquidation prices", () => {
    let checked = 0;
    let exact = 0;
    for (const { account } of fixtures) {
      if (account.mode !== "default" && account.mode !== "disabled") continue;
      for (const [dex, st] of Object.entries(account.states)) {
        if (!st) continue;
        const avail = Number(st.crossMarginSummary.accountValue) - Number(st.crossMaintenanceMarginUsed);
        for (const p of positions({ ...account, states: { [dex]: st } })) {
          if (p.isolated || p.liquidationPx == null || p.liquidationPx <= 0) continue;
          const side = Math.sign(p.size);
          const mmr = 1 / (2 * p.maxLeverage);
          const implied = p.markPx - (side * avail) / Math.abs(p.size) / (1 - mmr * side);
          if (implied <= 0) continue;
          const err = Math.abs(implied - p.liquidationPx) / p.liquidationPx;
          expect(err).toBeLessThan(0.02);
          if (err < 0.0001) exact++;
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(exact / checked).toBeGreaterThan(0.95);
  });

  test("isolated: the bucket's breaking price matches Hyperliquid's liquidation price within 1%", () => {
    let checked = 0;
    for (const { account } of fixtures) {
      for (const p of positions(account)) {
        if (!p.isolated || p.liquidationPx == null) continue;
        const mmr = maintenance(p.notional, p.maxLeverage) / p.notional;
        const side = Math.sign(p.size);
        const avail = p.marginUsed - maintenance(p.notional, p.maxLeverage);
        const implied = p.markPx - (side * avail) / Math.abs(p.size) / (1 - mmr * side);
        expect(Math.abs(implied - p.liquidationPx) / p.liquidationPx).toBeLessThan(0.01);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("unified: health per collateral token from available-after-maintenance", () => {
    const a = byName("unifiedAccount-0");
    const h = health(a);
    expect(h.worst?.kind).toBe("collateral");
    const avail = 109.421019;
    const maint = 90.694143;
    expect(h.bps).toBe(Math.round((avail / (avail + maint)) * 10_000));
  });

  test("unified with only an isolated position reads that position", () => {
    const h = health(byName("unifiedAccount-3-isolated"));
    expect(h.worst?.kind).toBe("isolated");
    expect(h.bps).toBeGreaterThan(0);
  });

  test("portfolio margin reads the ratio against 0.95", () => {
    const a = byName("portfolioMargin-5");
    const h = health(a);
    expect(h.worst?.kind).toBe("portfolio");
    expect(h.bps).toBe(Math.round((1 - 0.0149827709 / 0.95) * 10_000));
  });

  test("standard accounts with HIP-3 positions get a bucket per dex", () => {
    const h = health(byName("disabled-4-isolated-hip3"));
    const dexes = new Set(h.buckets.filter((b) => b.kind === "cross").map((b) => (b as { dex: string }).dex));
    expect(dexes.size).toBeGreaterThan(1);
  });

  test("an empty account is at full health", () => {
    const empty: RawAccount = { mode: "default", states: {} };
    expect(health(empty)).toEqual({ bps: 10_000, worst: null, buckets: [] });
  });
});

describe("pieces", () => {
  test("bucketHealth edges", () => {
    expect(bucketHealth(100, 0)).toBe(1);
    expect(bucketHealth(0, 10)).toBe(0);
    expect(bucketHealth(-5, 10)).toBe(0);
    expect(bucketHealth(10, 20)).toBe(0);
    expect(bucketHealth(100, 25)).toBe(0.75);
  });

  test("maintenance is continuous across tiers", () => {
    const tiers = [
      { lowerBound: 0, maxLeverage: 10 },
      { lowerBound: 3_000_000, maxLeverage: 5 },
    ];
    const below = maintenance(2_999_999.99, 10, tiers);
    const above = maintenance(3_000_000.01, 10, tiers);
    expect(Math.abs(above - below)).toBeLessThan(0.01);
    expect(maintenance(1_000_000, 10, tiers)).toBe(50_000);
    expect(maintenance(4_000_000, 10, tiers)).toBeCloseTo(4_000_000 * 0.1 - 3_000_000 * 0.05, 6);
  });

  test("eyes", () => {
    expect([0, 1, 2_999, 3_000, 5_999, 6_000, 10_000].map(eyes)).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });

  test("exposure nets the same coin across dexes", () => {
    const e = exposure([
      { dex: "", coin: "BTC", size: 1, notional: 100 } as never,
      { dex: "xyz", coin: "xyz:BTC", size: -1, notional: 40 } as never,
      { dex: "", coin: "ETH", size: -2, notional: 50 } as never,
    ]);
    expect(e).toEqual({ gross: 190, net: 110 });
  });
});
