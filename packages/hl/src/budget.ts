/** Thrown when the weight would not be free within the budget's longest wait. */
export class BudgetExhausted extends Error {
  constructor(waitMs: number) {
    super(`Hyperliquid weight budget exhausted; the next ${Math.ceil(waitMs / 1000)} s are spoken for`);
  }
}

/**
 * Token bucket over Hyperliquid's per-IP REST weight. Weight that depends on the size of a response is charged after
 * the fact and may push the bucket negative, which then delays the next caller.
 */
export class WeightBudget {
  private tokens: number;
  private last: number;
  private readonly rate: number;

  constructor(
    readonly perMinute: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    /** Longest a caller waits for weight before BudgetExhausted. Defaults to waiting indefinitely; set it to fail fast. */
    private readonly maxWaitMs = Infinity,
  ) {
    this.tokens = perMinute;
    this.last = now();
    this.rate = perMinute / 60_000;
  }

  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.perMinute, this.tokens + (t - this.last) * this.rate);
    this.last = t;
  }

  available(): number {
    this.refill();
    return this.tokens;
  }

  async take(weight: number): Promise<void> {
    this.refill();
    const deadline = this.now() + this.maxWaitMs;
    while (this.tokens < weight) {
      const wait = Math.ceil((weight - this.tokens) / this.rate);
      if (this.now() + wait > deadline) throw new BudgetExhausted(wait);
      await this.sleep(wait);
      this.refill();
    }
    this.tokens -= weight;
  }

  charge(weight: number): void {
    this.refill();
    this.tokens -= weight;
  }
}

const LIGHT = new Set(["l2Book", "allMids", "clearinghouseState", "orderStatus", "spotClearinghouseState", "exchangeStatus"]);

const PER_20_ITEMS = new Set([
  "recentTrades",
  "historicalOrders",
  "userFills",
  "userFillsByTime",
  "fundingHistory",
  "userFunding",
  "userNonFundingLedgerUpdates",
  "twapHistory",
  "userTwapSliceFills",
  "userTwapSliceFillsByTime",
  "delegatorHistory",
  "delegatorRewards",
]);

export function baseWeight(type: string): number {
  if (LIGHT.has(type)) return 2;
  if (type === "userRole") return 60;
  return 20;
}

export function itemWeight(type: string, items: number): number {
  if (PER_20_ITEMS.has(type)) return Math.floor(items / 20);
  if (type === "candleSnapshot") return Math.floor(items / 60);
  return 0;
}
