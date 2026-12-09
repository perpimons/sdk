import type {
  ClearinghouseStateResponse,
  MetaResponse,
  OrderStatusResponse,
  PerpDexsResponse,
  SpotClearinghouseStateResponse,
  SubAccountsResponse,
  UserAbstractionResponse,
  UserFillsByTimeResponse,
  ExtraAgentsResponse,
} from "@nktkas/hyperliquid/api/info";
import { WeightBudget, baseWeight, itemWeight } from "./budget.ts";
import { API_URL, type Network } from "./net.ts";

export type Fill = UserFillsByTimeResponse[number];
export type ClearinghouseState = ClearinghouseStateResponse;
export type SpotState = SpotClearinghouseStateResponse;
export type Abstraction = UserAbstractionResponse;
export type Meta = MetaResponse;
export type OrderStatus = OrderStatusResponse;

/** `status` is Hyperliquid's HTTP status, or 0 when no response arrived in time. */
export class InfoError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly requestType: string,
    options?: ErrorOptions,
  ) {
    super(`info ${requestType} failed with ${status}: ${body.slice(0, 200)}`, options);
  }
}

export interface InfoOptions {
  network: Network;
  budget?: WeightBudget;
  fetch?: typeof fetch;
  url?: string;
  /** Per attempt. */
  timeoutMs?: number;
  /** First retry delay; each further retry doubles it. */
  retryMs?: number;
}

const RETRIES = 3;

export class Info {
  readonly network: Network;
  readonly budget: WeightBudget | undefined;
  private readonly url: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retryMs: number;

  constructor(opts: InfoOptions) {
    this.network = opts.network;
    this.budget = opts.budget;
    this.url = `${opts.url ?? API_URL[opts.network]}/info`;
    this.fetch = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.retryMs = opts.retryMs ?? 1_000;
  }

  /**
   * Retries 429, 5xx, timeouts and dropped connections with backoff. A 429 means the whole IP is over Hyperliquid's
   * limit, so it also costs the shared budget ten seconds of weight: every caller behind it slows down, not only this one.
   */
  async request<T>(body: { type: string } & Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.budget?.take(baseWeight(body.type));
      let res: Response;
      let text: string;
      try {
        res = await this.fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        text = await res.text();
      } catch (error) {
        if (attempt < RETRIES) {
          await new Promise((r) => setTimeout(r, this.retryMs * 2 ** attempt));
          continue;
        }
        throw new InfoError(0, error instanceof Error ? error.message : String(error), body.type, { cause: error });
      }
      if (res.status === 429) this.budget?.charge(this.budget.perMinute / 6);
      if ((res.status === 429 || res.status >= 500) && attempt < RETRIES) {
        await new Promise((r) => setTimeout(r, this.retryMs * 2 ** attempt));
        continue;
      }
      if (!res.ok) throw new InfoError(res.status, text, body.type);
      const data = JSON.parse(text) as T;
      if (Array.isArray(data)) this.budget?.charge(itemWeight(body.type, data.length));
      return data;
    }
  }

  clearinghouseState(user: string, dex = ""): Promise<ClearinghouseState | null> {
    return this.request({ type: "clearinghouseState", user, ...(dex ? { dex } : {}) });
  }

  spotState(user: string): Promise<SpotState> {
    return this.request({ type: "spotClearinghouseState", user });
  }

  abstraction(user: string): Promise<Abstraction> {
    return this.request({ type: "userAbstraction", user });
  }

  perpDexs(): Promise<PerpDexsResponse> {
    return this.request({ type: "perpDexs" });
  }

  meta(dex = ""): Promise<Meta> {
    return this.request({ type: "meta", ...(dex ? { dex } : {}) });
  }

  allMids(dex = ""): Promise<Record<string, string>> {
    return this.request({ type: "allMids", ...(dex ? { dex } : {}) });
  }

  fillsByTime(user: string, startTime: number, endTime?: number): Promise<Fill[]> {
    return this.request({ type: "userFillsByTime", user, startTime, ...(endTime ? { endTime } : {}), aggregateByTime: false });
  }

  /** Approved maximum builder fee in tenths of a basis point. */
  maxBuilderFee(user: string, builder: string): Promise<number> {
    return this.request({ type: "maxBuilderFee", user, builder });
  }

  subAccounts(user: string): Promise<SubAccountsResponse> {
    return this.request({ type: "subAccounts", user });
  }

  agents(user: string): Promise<ExtraAgentsResponse> {
    return this.request({ type: "extraAgents", user });
  }

  orderStatus(user: string, oid: number | `0x${string}`): Promise<OrderStatus> {
    return this.request({ type: "orderStatus", user, oid });
  }
}
