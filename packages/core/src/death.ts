export interface FillLike {
  coin: string;
  px: string;
  sz: string;
  side: "B" | "A";
  time: number;
  startPosition: string;
  tid: number;
  hash: string;
  liquidation?: { liquidatedUser?: string; markPx: string; method: "market" | "backstop" } | null;
}

export interface Death {
  account: string;
  time: number;
  coin: string;
  /** The side of the position that went down, not of the fill. */
  direction: "long" | "short";
  method: "market" | "backstop";
  markPx: number;
  tid: number;
  hash: string;
  /** True when the first liquidation fill took only part of the position (the 20% slices above $100k notional). */
  partial: boolean;
}

/**
 * The earliest fill in `fills` that liquidated `account`. The counterparty's fill carries the same liquidation
 * object, so the liquidated user has to match: a market maker on the other side of a liquidation is not dead.
 */
export function findDeath(account: string, fills: FillLike[]): Death | null {
  const me = account.toLowerCase();
  let first: FillLike | null = null;
  for (const f of fills) {
    if (f.liquidation?.liquidatedUser?.toLowerCase() !== me) continue;
    if (!first || f.time < first.time || (f.time === first.time && f.tid < first.tid)) first = f;
  }
  if (!first) return null;
  const start = Number(first.startPosition);
  return {
    account: me,
    time: first.time,
    coin: first.coin,
    direction: start > 0 ? "long" : start < 0 ? "short" : first.side === "A" ? "long" : "short",
    method: first.liquidation!.method,
    markPx: Number(first.liquidation!.markPx),
    tid: first.tid,
    hash: first.hash,
    partial: Math.abs(Number(first.sz)) < Math.abs(start),
  };
}
