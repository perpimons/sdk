/** One reading of an account from an `AccountSource`. */
export interface Sample {
  /** Unix time, ms. */
  t: number;
  equity: number;
  /** Absolute net notional, netted per coin. */
  net: number;
  gross: number;
  healthBps: number;
  /** Net deposits minus withdrawals since the epoch opened, so transfers do not read as gains or losses. */
  flows?: number;
}

/**
 * A gap between two samples longer than this is credited only up to it: with readings every 5 to 10 minutes, one missed
 * reading still counts in full, while an hour without readings does not.
 */
export const MAX_GAP_MS = 20 * 60_000;

export const EXPOSURE_RATIO = 0.5;

const qualifies = (s: Sample) => s.equity > 0 && s.net >= EXPOSURE_RATIO * s.equity;

function intervals(samples: Sample[], from: number, to: number, maxGap: number) {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const out: { a: Sample; b: Sample; dt: number }[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    const start = Math.max(a.t, from);
    const end = Math.min(b.t, to, a.t + maxGap);
    if (end > start) out.push({ a, b, dt: end - start });
  }
  return out;
}

/**
 * Hours in [from, to) during which net notional was at least half of equity. An interval counts in full when both
 * ends qualify and half when one does.
 */
export function exposureHours(samples: Sample[], from: number, to: number, maxGap = MAX_GAP_MS): number {
  let ms = 0;
  for (const { a, b, dt } of intervals(samples, from, to, maxGap)) {
    const q = (qualifies(a) ? 1 : 0) + (qualifies(b) ? 1 : 0);
    ms += (dt * q) / 2;
  }
  return ms / 3_600_000;
}

/** Time-weighted gross leverage over the intervals the samples cover; 0 with fewer than two samples. */
export function leverageAverage(samples: Sample[], from: number, to: number, maxGap = MAX_GAP_MS): number {
  let weighted = 0;
  let total = 0;
  for (const { a, dt } of intervals(samples, from, to, maxGap)) {
    if (a.equity <= 0) continue;
    weighted += (a.gross / a.equity) * dt;
    total += dt;
  }
  return total === 0 ? 0 : weighted / total;
}

/** Time-weighted equity, used for the $100 floor so a deposit just before the close does not qualify a pet. */
export function equityAverage(samples: Sample[], from: number, to: number, maxGap = MAX_GAP_MS): number {
  let weighted = 0;
  let total = 0;
  for (const { a, b, dt } of intervals(samples, from, to, maxGap)) {
    weighted += ((a.equity + b.equity) / 2) * dt;
    total += dt;
  }
  return total === 0 ? 0 : weighted / total;
}

/**
 * Mood: drawdown from the epoch's peak of transfer-adjusted equity, in bps. Equity below zero after a positive peak
 * reads as a full drawdown; an epoch with no positive peak reads as none.
 */
export function drawdownBps(samples: Sample[]): number {
  let peak = 0;
  let last = 0;
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    last = s.equity - (s.flows ?? 0);
    if (last > peak) peak = last;
  }
  if (peak <= 0) return 0;
  return Math.min(10_000, Math.max(0, Math.round(((peak - last) / peak) * 10_000)));
}
