import { num, positions, type Position, type RawAccount } from "./account.ts";

/** Portfolio margin accounts become liquidatable above this ratio (Hyperliquid docs, trading/portfolio-margin). */
export const PORTFOLIO_LIQUIDATION_RATIO = 0.95;

export type MarginTier = { lowerBound: number; maxLeverage: number };
export type TierLookup = (dex: string, coin: string) => MarginTier[] | undefined;

export type Bucket =
  | { kind: "cross"; dex: string; equity: number; maintenance: number; health: number }
  | { kind: "isolated"; dex: string; coin: string; equity: number; maintenance: number; health: number }
  | { kind: "collateral"; token: number; equity: number; maintenance: number; health: number }
  | { kind: "portfolio"; ratio: number; health: number };

export interface Health {
  /** 0 at liquidation, 10000 with nothing at risk. The worst bucket's reading. */
  bps: number;
  worst: Bucket | null;
  buckets: Bucket[];
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Share of the bucket's equity that can still be lost before maintenance is breached. */
export function bucketHealth(equity: number, maintenance: number): number {
  if (maintenance <= 0) return 1;
  if (equity <= 0) return 0;
  return clamp01(1 - maintenance / equity);
}

/**
 * Maintenance margin is half the initial margin at the tier's max leverage. Across tiers the requirement is kept
 * continuous with a deduction, so a position crossing a tier boundary does not jump.
 */
export function maintenance(notional: number, maxLeverage: number, tiers?: MarginTier[]): number {
  if (!tiers || tiers.length === 0) return notional / (2 * maxLeverage);
  let deduction = 0;
  let prevRate = 1 / (2 * tiers[0]!.maxLeverage);
  let rate = prevRate;
  for (let i = 1; i < tiers.length; i++) {
    const t = tiers[i]!;
    if (notional < t.lowerBound) break;
    rate = 1 / (2 * t.maxLeverage);
    deduction += t.lowerBound * (rate - prevRate);
    prevRate = rate;
  }
  return Math.max(0, notional * rate - deduction);
}

function isolatedBuckets(ps: Position[], tiers?: TierLookup): Bucket[] {
  return ps
    .filter((p) => p.isolated)
    .map((p) => {
      const m = maintenance(p.notional, p.maxLeverage, tiers?.(p.dex, p.coin));
      return { kind: "isolated", dex: p.dex, coin: p.coin, equity: p.marginUsed, maintenance: m, health: bucketHealth(p.marginUsed, m) };
    });
}

export interface HealthOptions {
  tiers?: TierLookup;
  /** Spot token index each perp dex settles in. Defaults to USDC (0). */
  collateralOf?: (dex: string) => number;
}

export function health(account: RawAccount, opts: HealthOptions = {}): Health {
  const ps = positions(account);
  const buckets: Bucket[] = [];

  if (account.mode === "portfolioMargin" && account.spot?.portfolioMarginRatio != null) {
    const ratio = num(account.spot.portfolioMarginRatio);
    buckets.push({ kind: "portfolio", ratio, health: clamp01(1 - ratio / PORTFOLIO_LIQUIDATION_RATIO) });
  } else if (account.mode === "unifiedAccount" && account.spot?.tokenToAvailableAfterMaintenance) {
    const collateralOf = opts.collateralOf ?? (() => 0);
    const maint = new Map<number, number>();
    for (const [dex, st] of Object.entries(account.states)) {
      const token = collateralOf(dex);
      maint.set(token, (maint.get(token) ?? 0) + num(st?.crossMaintenanceMarginUsed));
    }
    for (const [token, availStr] of account.spot.tokenToAvailableAfterMaintenance) {
      const m = maint.get(token) ?? 0;
      if (m <= 0) continue;
      const eq = num(availStr) + m;
      buckets.push({ kind: "collateral", token, equity: eq, maintenance: m, health: bucketHealth(eq, m) });
    }
  } else {
    for (const [dex, st] of Object.entries(account.states)) {
      if (!st) continue;
      const m = num(st.crossMaintenanceMarginUsed);
      if (m <= 0) continue;
      const eq = num(st.crossMarginSummary.accountValue);
      buckets.push({ kind: "cross", dex, equity: eq, maintenance: m, health: bucketHealth(eq, m) });
    }
  }
  buckets.push(...isolatedBuckets(ps, opts.tiers));

  let worst: Bucket | null = null;
  for (const b of buckets) if (!worst || b.health < worst.health) worst = b;
  return { bps: Math.round((worst?.health ?? 1) * 10_000), worst, buckets };
}

/** Lit eyes: 3 from 60% health, 2 from 30%, 1 above zero, 0 at liquidation. */
export function eyes(healthBps: number): 0 | 1 | 2 | 3 {
  if (healthBps <= 0) return 0;
  if (healthBps < 3_000) return 1;
  if (healthBps < 6_000) return 2;
  return 3;
}
