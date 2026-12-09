import type { HealthOptions, MarginTier } from "@perpimons/core";
import type { Info } from "./info.ts";

const TTL_MS = 3_600_000;

interface Dex {
  at: number;
  collateral: number;
  tiers: Map<string, MarginTier[]>;
}

/**
 * What health needs from each perp dex beyond the account itself: the margin tiers of every coin and the spot token the
 * dex settles in. Read from `meta` at most once an hour per dex. Coins whose table id is below 50 have a single tier
 * at their max leverage and are left to the position's own `maxLeverage`.
 */
export class Markets {
  private dexes = new Map<string, Dex>();

  constructor(
    private readonly info: Info,
    private readonly now: () => number = Date.now,
  ) {}

  private async load(dex: string): Promise<void> {
    const hit = this.dexes.get(dex);
    if (hit && this.now() - hit.at < TTL_MS) return;
    const meta = await this.info.meta(dex);
    const tables = new Map(meta.marginTables.map(([id, t]) => [id, t.marginTiers.map((x) => ({ lowerBound: Number(x.lowerBound), maxLeverage: x.maxLeverage }))]));
    const tiers = new Map<string, MarginTier[]>();
    for (const u of meta.universe) {
      const t = tables.get(u.marginTableId);
      if (t) tiers.set(u.name, t);
    }
    this.dexes.set(dex, { at: this.now(), collateral: meta.collateralToken, tiers });
  }

  /** Health options covering `dexes`; the main dex is always included. */
  async options(dexes: string[]): Promise<Required<HealthOptions>> {
    await Promise.all([...new Set(["", ...dexes])].map((d) => this.load(d)));
    return {
      tiers: (dex, coin) => this.dexes.get(dex)?.tiers.get(coin),
      collateralOf: (dex) => this.dexes.get(dex)?.collateral ?? 0,
    };
  }
}
