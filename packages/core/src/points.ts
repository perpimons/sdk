/** Fees and points are integers in micro-USD (1e6 = $1 of builder fees at 1×). */
export type Micro = bigint;

export const MICRO = 1_000_000n;

export interface PointsParams {
  minAccountValue: number;
  minExposureHours: number;
  /** Streak day at which the multiplier reaches its maximum. */
  fullStreak: number;
  maxMultiplierBps: number;
  /** Time-averaged leverage above which an epoch's points are scaled by `leverageFactorBps`. */
  leverageCap: number;
  leverageFactorBps: number;
  /**
   * The multiplier applies only to fees up to `capFactor` times the pet's average daily fees; fees above that count
   * at 1×. 0 turns the cap off. With `trailingEpochs` at 0 the average covers the whole streak, so a long run of cheap
   * days cannot be cashed in with one large day.
   */
  capFactor: number;
  /** Eligible epochs the average looks back over; 0 means the whole current streak. */
  trailingEpochs: number;
}

export const DEFAULT_POINTS: PointsParams = {
  minAccountValue: 100,
  minExposureHours: 4,
  fullStreak: 90,
  maxMultiplierBps: 50_000,
  leverageCap: 15,
  leverageFactorBps: 5_000,
  capFactor: 2,
  trailingEpochs: 0,
};

/** 1× on day one rising linearly to the maximum on `fullStreak`. */
export function multiplierBps(streak: number, p: PointsParams = DEFAULT_POINTS): number {
  if (!Number.isInteger(p.fullStreak) || p.fullStreak < 2) throw new RangeError("fullStreak must be an integer of at least 2");
  if (streak <= 1) return 10_000;
  const s = Math.min(streak, p.fullStreak);
  return 10_000 + Math.floor(((p.maxMultiplierBps - 10_000) * (s - 1)) / (p.fullStreak - 1));
}

export interface EpochActivity {
  alive: boolean;
  accountValue: number;
  exposureHours: number;
  builderFills: number;
  fees: Micro;
  leverageAvg: number;
}

export type Ineligible = "dead" | "account_value" | "exposure" | "no_builder_fill";

export interface Settlement {
  eligible: boolean;
  reasons: Ineligible[];
  streak: number;
  multiplierBps: number;
  points: Micro;
  /** Fees this epoch that counted toward the pet's trailing average. */
  fees: Micro;
}

/** Comparisons are written so a missing or NaN reading fails the check instead of passing it. */
export function eligibility(a: EpochActivity, p: PointsParams = DEFAULT_POINTS): Ineligible[] {
  const reasons: Ineligible[] = [];
  if (!a.alive) reasons.push("dead");
  if (!(a.accountValue >= p.minAccountValue)) reasons.push("account_value");
  if (!(a.exposureHours >= p.minExposureHours)) reasons.push("exposure");
  if (!(a.builderFills >= 1)) reasons.push("no_builder_fill");
  return reasons;
}

/** Average fees over the last `trailingEpochs` eligible epochs (all of them when 0); empty history averages to zero. */
export function trailingAverage(history: Micro[], p: PointsParams = DEFAULT_POINTS): Micro {
  const recent = p.trailingEpochs > 0 ? history.slice(-p.trailingEpochs) : history;
  if (recent.length === 0) return 0n;
  return recent.reduce((s, f) => s + f, 0n) / BigInt(recent.length);
}

/**
 * Settles one epoch for one pet. An ineligible epoch adds no day and pays nothing, and the streak holds. Death resets
 * the streak to zero. `history` is the fees of previous eligible epochs, oldest first.
 */
export function settle(streak: number, a: EpochActivity, history: Micro[], p: PointsParams = DEFAULT_POINTS): Settlement {
  const reasons = eligibility(a, p);
  if (!a.alive) return { eligible: false, reasons, streak: 0, multiplierBps: 10_000, points: 0n, fees: 0n };
  if (reasons.length > 0) return { eligible: false, reasons, streak, multiplierBps: multiplierBps(streak, p), points: 0n, fees: 0n };

  const next = streak + 1;
  const m = BigInt(multiplierBps(next, p));
  let boosted = a.fees;
  if (p.capFactor > 0 && history.length > 0) {
    const cap = (trailingAverage(history, p) * BigInt(Math.round(p.capFactor * 100))) / 100n;
    if (boosted > cap) boosted = cap;
  }
  let points = (boosted * m) / 10_000n + (a.fees - boosted);
  if (a.leverageAvg > p.leverageCap) points = (points * BigInt(p.leverageFactorBps)) / 10_000n;
  return { eligible: true, reasons, streak: next, multiplierBps: Number(m), points, fees: a.fees };
}
