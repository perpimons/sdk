// Structural shapes of Hyperliquid's info responses, kept minimal so the browser can use core without @nktkas/hyperliquid.

export type Mode = "default" | "unifiedAccount" | "portfolioMargin" | "disabled";

export interface RawPosition {
  coin: string;
  szi: string;
  leverage: { type: "cross"; value: number } | { type: "isolated"; value: number; rawUsd: string };
  entryPx: string;
  positionValue: string;
  unrealizedPnl: string;
  liquidationPx: string | null;
  marginUsed: string;
  maxLeverage: number;
}

export interface RawSummary {
  accountValue: string;
  totalNtlPos: string;
  totalMarginUsed: string;
}

export interface RawClearinghouse {
  marginSummary: RawSummary;
  crossMarginSummary: RawSummary;
  crossMaintenanceMarginUsed: string;
  withdrawable: string;
  assetPositions: { position: RawPosition }[];
  time: number;
}

export interface RawSpot {
  balances: { coin: string; token: number; total: string; hold: string }[];
  tokenToAvailableAfterMaintenance?: [number, string][];
  portfolioMarginRatio?: string;
  portfolioMarginEnabled?: boolean;
}

/** One account as read at one moment: every perp dex it trades on (`""` is the main dex) plus spot. */
export interface RawAccount {
  mode: Mode;
  states: Record<string, RawClearinghouse | null>;
  spot?: RawSpot;
}

export interface Position {
  dex: string;
  coin: string;
  size: number;
  entryPx: number;
  markPx: number;
  notional: number;
  unrealizedPnl: number;
  liquidationPx: number | null;
  marginUsed: number;
  isolated: boolean;
  leverage: number;
  maxLeverage: number;
}

const STABLES = new Set(["USDC", "USDT0", "USDH", "USDE", "USDT"]);

export const num = (s: string | null | undefined): number => (s == null ? 0 : Number(s));

export function positions(account: RawAccount): Position[] {
  const out: Position[] = [];
  for (const [dex, state] of Object.entries(account.states)) {
    for (const { position: p } of state?.assetPositions ?? []) {
      const size = num(p.szi);
      if (size === 0) continue;
      const notional = num(p.positionValue);
      out.push({
        dex,
        coin: p.coin,
        size,
        entryPx: num(p.entryPx),
        markPx: notional / Math.abs(size),
        notional,
        unrealizedPnl: num(p.unrealizedPnl),
        liquidationPx: p.liquidationPx == null ? null : num(p.liquidationPx),
        marginUsed: num(p.marginUsed),
        isolated: p.leverage.type === "isolated",
        leverage: p.leverage.value,
        maxLeverage: p.maxLeverage,
      });
    }
  }
  return out;
}

/**
 * Account equity in USD. Standard accounts keep perp and spot balances apart, so both count. Unified and portfolio
 * margin accounts hold one balance per asset on the spot side, which already includes perp results. Non-stable spot
 * holdings are left out: they are not margin in standard mode and the pet reads margin, not net worth.
 */
export function equity(account: RawAccount): number {
  const spotStable = (account.spot?.balances ?? []).filter((b) => STABLES.has(b.coin)).reduce((s, b) => s + num(b.total), 0);
  if (account.mode === "unifiedAccount" || account.mode === "portfolioMargin") return spotStable;
  const perps = Object.values(account.states).reduce((s, st) => s + num(st?.marginSummary.accountValue), 0);
  return perps + spotStable;
}

export interface Exposure {
  gross: number;
  /** Sum over coins of the absolute net notional, netting the same coin across dexes. */
  net: number;
}

export function exposure(ps: Position[]): Exposure {
  const byCoin = new Map<string, number>();
  let gross = 0;
  for (const p of ps) {
    gross += p.notional;
    const coin = p.coin.includes(":") ? p.coin.split(":")[1]! : p.coin;
    byCoin.set(coin, (byCoin.get(coin) ?? 0) + Math.sign(p.size) * p.notional);
  }
  let net = 0;
  for (const v of byCoin.values()) net += Math.abs(v);
  return { gross, net };
}
