import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { findDeath, type FillLike } from "../src/death.ts";
import { epochDay, epochEnd, epochOf, epochStart } from "../src/epoch.ts";
import { MerkleTree, leafHash, verify } from "../src/merkle.ts";
import { DEFAULT_POINTS, MICRO, eligibility, multiplierBps, settle, type EpochActivity } from "../src/points.ts";
import { drawdownBps, equityAverage, exposureHours, leverageAverage, type Sample } from "../src/samples.ts";

const H = 3_600_000;
const sample = (t: number, equity: number, net: number, gross = net): Sample => ({ t, equity, net, gross, healthBps: 10_000 });

describe("epochs", () => {
  const genesis = Date.UTC(2027, 0, 1) / 1000;
  test("boundaries", () => {
    expect(epochOf(genesis, genesis)).toBe(0);
    expect(epochOf(genesis + 86_399, genesis)).toBe(0);
    expect(epochOf(genesis + 86_400, genesis)).toBe(1);
    expect(epochEnd(3, genesis)).toBe(epochStart(4, genesis));
    expect(epochDay(0, genesis)).toBe("20270101");
    expect(epochDay(31, genesis)).toBe("20270201");
    expect(() => epochOf(genesis - 1, genesis)).toThrow();
  });
});

describe("samples", () => {
  test("a steady exposed account over 6 hours earns 6 exposure-hours", () => {
    const s = Array.from({ length: 37 }, (_, i) => sample(i * 10 * 60_000, 1_000, 600));
    expect(exposureHours(s, 0, 24 * H)).toBeCloseTo(6, 6);
  });

  test("below half of equity earns nothing", () => {
    const s = Array.from({ length: 37 }, (_, i) => sample(i * 10 * 60_000, 1_000, 499));
    expect(exposureHours(s, 0, 24 * H)).toBe(0);
  });

  test("gaps beyond 20 minutes are not credited past the cap", () => {
    const s = [sample(0, 1_000, 1_000), sample(5 * H, 1_000, 1_000)];
    expect(exposureHours(s, 0, 24 * H)).toBeCloseTo(1 / 3, 6);
  });

  test("intervals are clipped to the epoch", () => {
    const s = Array.from({ length: 13 }, (_, i) => sample(-H + i * 10 * 60_000, 1_000, 1_000));
    expect(exposureHours(s, 0, 24 * H)).toBeCloseTo(1, 6);
  });

  test("one qualifying end counts half", () => {
    const s = [sample(0, 1_000, 1_000), sample(10 * 60_000, 1_000, 0)];
    expect(exposureHours(s, 0, H)).toBeCloseTo(1 / 12, 6);
  });

  test("leverage and equity are time-weighted", () => {
    const s = [sample(0, 100, 0, 1_000), sample(10 * 60_000, 100, 0, 3_000), sample(30 * 60_000, 100, 0, 3_000)];
    expect(leverageAverage(s, 0, H)).toBeCloseTo((10 * 10 + 30 * 20) / 30, 6);
    expect(equityAverage([sample(0, 100, 0), sample(10 * 60_000, 300, 0)], 0, H)).toBe(200);
  });

  test("drawdown ignores transfers", () => {
    const withdrawal = [
      { ...sample(0, 1_000, 0), flows: 0 },
      { ...sample(1, 500, 0), flows: -500 },
    ];
    expect(drawdownBps(withdrawal)).toBe(0);
    expect(drawdownBps([sample(0, 1_000, 0), sample(1, 1_200, 0), sample(2, 900, 0)])).toBe(2_500);
  });

  test("drawdown caps at 10,000 bps when equity goes negative", () => {
    expect(drawdownBps([sample(0, 1_000, 0), sample(1, -4_000, 0)])).toBe(10_000);
    expect(drawdownBps([sample(0, -50, 0)])).toBe(0);
  });

  test("exposure-hours never exceed the window and never go negative", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ t: fc.integer({ min: -H, max: 25 * H }), equity: fc.double({ min: 0, max: 1e7, noNaN: true }), net: fc.double({ min: 0, max: 1e8, noNaN: true }) }), { maxLength: 200 }),
        (raw) => {
          const hrs = exposureHours(raw.map((r) => sample(r.t, r.equity, r.net)), 0, 24 * H);
          return hrs >= 0 && hrs <= 24 + 1e-9;
        },
      ),
    );
  });
});

describe("points", () => {
  const active: EpochActivity = { alive: true, accountValue: 1_000, exposureHours: 6, builderFills: 3, fees: 10n * MICRO, leverageAvg: 5 };

  test("missing or NaN readings make a day ineligible rather than eligible", () => {
    expect(eligibility({ ...active, accountValue: Number.NaN })).toEqual(["account_value"]);
    expect(eligibility({ ...active, exposureHours: Number.NaN })).toEqual(["exposure"]);
    expect(eligibility({ ...active, builderFills: Number.NaN })).toEqual(["no_builder_fill"]);
    expect(eligibility(active)).toEqual([]);
  });

  test("a full streak shorter than two days is refused instead of dividing by zero", () => {
    expect(() => multiplierBps(5, { ...DEFAULT_POINTS, fullStreak: 1 })).toThrow("fullStreak");
  });

  test("multiplier runs 1x on day one to 5x on day 90", () => {
    expect(multiplierBps(1)).toBe(10_000);
    expect(multiplierBps(90)).toBe(50_000);
    expect(multiplierBps(400)).toBe(50_000);
    expect(multiplierBps(46)).toBeGreaterThan(29_000);
  });

  test("day one pays fees at 1x", () => {
    const s = settle(0, active, []);
    expect(s).toMatchObject({ eligible: true, streak: 1, multiplierBps: 10_000, points: 10n * MICRO });
  });

  test("an ineligible epoch holds the streak and pays nothing", () => {
    const s = settle(30, { ...active, exposureHours: 1 }, []);
    expect(s).toMatchObject({ eligible: false, streak: 30, points: 0n, reasons: ["exposure"] });
  });

  test("death resets the streak", () => {
    expect(settle(80, { ...active, alive: false }, [])).toMatchObject({ streak: 0, points: 0n });
  });

  test("high leverage halves points", () => {
    expect(settle(0, { ...active, leverageAvg: 16 }, []).points).toBe(5n * MICRO);
  });

  test("the cap stops a cheap streak from boosting a sudden size-up", () => {
    const history = Array(30).fill(MICRO / 100n);
    const s = settle(89, { ...active, fees: 1_000n * MICRO }, history);
    const cap = (MICRO / 100n) * 2n;
    expect(s.points).toBe(cap * 5n + (1_000n * MICRO - cap));
  });

  test("a steady trader keeps the full multiplier", () => {
    const history = Array(30).fill(10n * MICRO);
    expect(settle(89, active, history).points).toBe(50n * MICRO);
  });

  test("points never fall below fees at 1x or exceed fees at the max, before the leverage band", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400 }), fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.array(fc.bigInt({ min: 0n, max: 10n ** 12n }), { maxLength: 40 }), (streak, fees, history) => {
        const s = settle(streak, { ...active, fees }, history);
        return s.points >= fees && s.points <= (fees * BigInt(DEFAULT_POINTS.maxMultiplierBps)) / 10_000n;
      }),
    );
  });
});

describe("merkle", () => {
  const leaves = Array.from({ length: 13 }, (_, i) => ({ epoch: 7, petId: BigInt(i + 1), owner: `0x${(i + 1).toString(16).padStart(40, "0")}` as const, points: BigInt(i * 1_000 + 1) }));

  test("every leaf proves against the root", () => {
    const tree = new MerkleTree(leaves.map(leafHash));
    for (const l of leaves) expect(verify(tree.proof(leafHash(l)), tree.root, leafHash(l))).toBe(true);
  });

  test("root does not depend on input order", () => {
    expect(new MerkleTree(leaves.map(leafHash).reverse()).root).toBe(new MerkleTree(leaves.map(leafHash)).root);
  });

  test("a changed leaf fails", () => {
    const tree = new MerkleTree(leaves.map(leafHash));
    const forged = leafHash({ ...leaves[0]!, points: leaves[0]!.points + 1n });
    expect(verify(tree.proof(leafHash(leaves[0]!)), tree.root, forged)).toBe(false);
  });

  test("single leaf", () => {
    const tree = new MerkleTree([leafHash(leaves[0]!)]);
    expect(tree.root).toBe(leafHash(leaves[0]!));
    expect(tree.proof(leafHash(leaves[0]!))).toEqual([]);
  });

  test("duplicates are refused", () => {
    expect(() => new MerkleTree([leafHash(leaves[0]!), leafHash(leaves[0]!)])).toThrow();
  });
});

describe("death", () => {
  const dir = join(import.meta.dir, "fixtures/liquidations");
  const cases = readdirSync(dir).map((f) => require(join(dir, f)) as { victim: string; counterparty: string; victimFills: FillLike[]; counterpartyFills: FillLike[] });

  test.each(cases.map((c, i) => [i, c] as const))("recorded liquidation %d is found on the victim and not on the counterparty", (_, c) => {
    const d = findDeath(c.victim, c.victimFills);
    expect(d).not.toBeNull();
    expect(d!.method).toBe("market");
    expect(d!.direction).toBe("long");
    expect(findDeath(c.counterparty, c.counterpartyFills)).toBeNull();
  });

  test("ordinary fills are not deaths", () => {
    expect(findDeath("0xabc", [{ coin: "BTC", px: "1", sz: "1", side: "B", time: 1, startPosition: "0", tid: 1, hash: "0x", liquidation: null }])).toBeNull();
  });

  test("partial slice is flagged", () => {
    const f: FillLike = { coin: "BTC", px: "1", sz: "2", side: "A", time: 5, startPosition: "10", tid: 9, hash: "0x1", liquidation: { liquidatedUser: "0xAbC", markPx: "1", method: "market" } };
    expect(findDeath("0xabc", [f])).toMatchObject({ partial: true, direction: "long" });
  });
});
