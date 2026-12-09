import type { Mode, RawAccount, RawClearinghouse, RawSpot } from "@perpimons/core";
import type { Fill, Info } from "./info.ts";

/**
 * Where account readings come from. `PublicSource` polls Hyperliquid's REST API inside a weight budget; another source,
 * such as a local node, can implement the same interface.
 */
export interface AccountSource {
  readonly kind: string;
  read(user: string, dexes: string[]): Promise<RawAccount>;
  /** Every fill of `user` in [from, to], oldest first. */
  fills(user: string, from: number, to: number): Promise<Fill[]>;
  /**
   * How many of an account's most recent fills the source can return at all. A full answer whose oldest fill is later
   * than `from` has lost the start of the window.
   */
  readonly fillsCap?: number;
  /** Perp dexes on which `user` holds positions now. Expensive on the public source; call rarely. */
  discoverDexes(user: string): Promise<string[]>;
  /** Lowercase addresses of the master's sub-accounts. */
  subAccounts(master: string): Promise<string[]>;
  cachedMode?(user: string): Mode | undefined;
}

const MODE_TTL_MS = 6 * 3_600_000;
const SPOT_TTL_MS = 3_600_000;
const DEX_LIST_TTL_MS = 6 * 3_600_000;
const FILLS_PAGE = 2_000;
/** Hyperliquid serves only an account's 10,000 most recent fills. */
export const FILLS_CAP = 10_000;

export const needsSpot = (mode: Mode | undefined) => mode === "unifiedAccount" || mode === "portfolioMargin";

export class PublicSource implements AccountSource {
  readonly kind = "public";
  readonly fillsCap = FILLS_CAP;
  private modes = new Map<string, { mode: Mode; at: number }>();
  private dexList?: { names: string[]; at: number };

  constructor(
    private readonly info: Info,
    private readonly now: () => number = Date.now,
  ) {}

  private async mode(user: string): Promise<Mode> {
    const hit = this.modes.get(user);
    if (hit && this.now() - hit.at < MODE_TTL_MS) return hit.mode;
    const mode = (await this.info.abstraction(user)) as Mode;
    this.modes.set(user, { mode, at: this.now() });
    return mode;
  }

  /**
   * Unified and portfolio margin accounts keep their margin on the spot side, so spot is read every time. Standard
   * accounts only use spot stablecoins for equity, which can be an hour old.
   */
  async read(user: string, dexes: string[]): Promise<RawAccount> {
    const mode = await this.mode(user);
    const unique = [...new Set(["", ...dexes])];
    const states: Record<string, RawClearinghouse | null> = {};
    await Promise.all(
      unique.map(async (dex) => {
        states[dex] = (await this.info.clearinghouseState(user, dex)) as RawClearinghouse | null;
      }),
    );
    const spot = await this.spot(user, needsSpot(mode));
    return { mode, states, spot };
  }

  private spots = new Map<string, { spot: RawSpot; at: number }>();

  private async spot(user: string, fresh: boolean): Promise<RawSpot> {
    const hit = this.spots.get(user);
    if (!fresh && hit && this.now() - hit.at < SPOT_TTL_MS) return hit.spot;
    const spot = (await this.info.spotState(user)) as unknown as RawSpot;
    this.spots.set(user, { spot, at: this.now() });
    return spot;
  }

  cachedMode(user: string): Mode | undefined {
    return this.modes.get(user)?.mode;
  }

  async fills(user: string, from: number, to: number): Promise<Fill[]> {
    const out: Fill[] = [];
    let start = from;
    for (;;) {
      const page = await this.info.fillsByTime(user, start, to);
      out.push(...page);
      if (page.length < FILLS_PAGE) break;
      const last = Math.max(...page.map((f) => f.time));
      if (last <= start) break;
      start = last;
    }
    const seen = new Set<string>();
    return out
      .filter((f) => {
        const k = `${f.tid}:${f.hash}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => a.time - b.time || a.tid - b.tid);
  }

  async subAccounts(master: string): Promise<string[]> {
    return ((await this.info.subAccounts(master)) ?? []).map((s) => s.subAccountUser.toLowerCase());
  }

  async discoverDexes(user: string): Promise<string[]> {
    if (!this.dexList || this.now() - this.dexList.at > DEX_LIST_TTL_MS) {
      this.dexList = { names: (await this.info.perpDexs()).map((d) => (d ? d.name : "")), at: this.now() };
    }
    const active: string[] = [];
    for (const dex of this.dexList.names) {
      if (!dex) continue;
      const st = await this.info.clearinghouseState(user, dex);
      if (st && st.assetPositions.length > 0) active.push(dex);
    }
    return active;
  }
}
