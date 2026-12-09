import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { SymbolConverter, formatPrice, formatSize } from "@nktkas/hyperliquid/utils";
import type { Hex, LocalAccount } from "viem";
import { Info } from "./info.ts";
import { API_URL, type Network } from "./net.ts";

/** Hyperliquid's caps on builder fees, in tenths of a basis point: 0.1% on perps, 1% on spot. */
export const FEE_CAP = { perp: 100, spot: 1_000 } as const;

/** 30 → "0.03%". Hyperliquid takes the approval as a percent string. */
export function feeRatePercent(tenthsBps: number): string {
  if (!Number.isInteger(tenthsBps) || tenthsBps < 0) throw new RangeError("fee must be a non-negative whole number of tenths of a basis point");
  const pct = tenthsBps / 1_000;
  return `${Number(pct.toFixed(4))}%`;
}

export function transport(network: Network): HttpTransport {
  return new HttpTransport({ isTestnet: network === "testnet", apiUrl: API_URL[network] });
}

export function exchangeFor(network: Network, wallet: LocalAccount): ExchangeClient {
  return new ExchangeClient({ transport: transport(network), wallet });
}

export class NotApproved extends Error {
  constructor(
    readonly approvedTenthsBps: number,
    readonly wantedTenthsBps: number,
  ) {
    super(
      approvedTenthsBps === 0
        ? "This account has not approved the Perpimons builder fee yet."
        : `This account approved up to ${feeRatePercent(approvedTenthsBps)}, below the ${feeRatePercent(wantedTenthsBps)} the order needs.`,
    );
  }
}

/** The user's main wallet signs this once. Agents cannot. */
export function approveBuilderFee(ex: ExchangeClient, builder: `0x${string}`, maxTenthsBps: number) {
  if (maxTenthsBps > FEE_CAP.spot) throw new RangeError("above Hyperliquid's cap");
  return ex.approveBuilderFee({ builder, maxFeeRate: feeRatePercent(maxTenthsBps) });
}

/** Agent names carry their expiry; Hyperliquid accepts at most 180 days out. */
export function agentName(label: string, validUntilMs: number): string {
  return `${label} valid_until ${validUntilMs}`;
}

export const MAX_AGENT_DAYS = 180;

export function approveAgent(ex: ExchangeClient, agent: `0x${string}`, label: string, validUntilMs: number) {
  const max = Date.now() + MAX_AGENT_DAYS * 86_400_000;
  if (validUntilMs > max) throw new RangeError(`agent expiry is more than ${MAX_AGENT_DAYS} days out`);
  return ex.approveAgent({ agentAddress: agent, agentName: agentName(label, validUntilMs) });
}

export interface Ticket {
  coin: string;
  side: "buy" | "sell";
  size: number;
  kind: "market" | "limit";
  limitPx?: number;
  tif?: "Gtc" | "Ioc" | "Alo";
  reduceOnly?: boolean;
  takeProfitPx?: number;
  stopLossPx?: number;
  /** Market orders are IOC limits this far through the mid. */
  slippageBps?: number;
  clientOrderId?: Hex;
  expiresAfter?: number;
}

export interface RouterOptions {
  network: Network;
  /** The account that trades (the master, or a sub-account through vaultAddress). */
  user: `0x${string}`;
  wallet: LocalAccount;
  builder: `0x${string}`;
  perpFee: number;
  spotFee: number;
  info?: Info;
  vaultAddress?: `0x${string}`;
}

/**
 * Places ticket orders through the Perpimons builder code. Every order carries the builder; the approved maximum is
 * checked first so a refusal comes back as a plain message rather than an exchange error.
 */
export class Router {
  readonly info: Info;
  private readonly ex: ExchangeClient;
  private symbols?: Promise<SymbolConverter>;

  constructor(readonly opts: RouterOptions) {
    this.info = opts.info ?? new Info({ network: opts.network });
    this.ex = exchangeFor(opts.network, opts.wallet);
  }

  private converter() {
    this.symbols ??= SymbolConverter.create({ transport: transport(this.opts.network), dexs: true }).catch((error) => {
      this.symbols = undefined;
      throw error;
    });
    return this.symbols;
  }

  /** Accepts a spot pair by name ("HYPE/USDC") or by Hyperliquid's "@index" id. */
  private async market(coin: string) {
    const sym = await this.converter();
    const name = coin.startsWith("@") ? (sym.getSymbolBySpotPairId(coin) ?? coin) : coin;
    const asset = sym.getAssetId(name);
    const szDecimals = sym.getSzDecimals(name);
    if (asset === undefined || szDecimals === undefined) throw new Error(`unknown market ${coin}`);
    return { sym, name, asset, szDecimals };
  }

  isSpot(coin: string) {
    return coin.includes("/") || coin.startsWith("@");
  }

  async ensureApproved(fee: number): Promise<void> {
    const approved = await this.info.maxBuilderFee(this.opts.user, this.opts.builder);
    if (approved < fee) throw new NotApproved(approved, fee);
  }

  async build(t: Ticket) {
    if (t.clientOrderId !== undefined && !/^0x[0-9a-f]{32}$/i.test(t.clientOrderId)) throw new Error("clientOrderId must be 128-bit hex");
    if (t.expiresAfter !== undefined && (!Number.isSafeInteger(t.expiresAfter) || t.expiresAfter <= Date.now())) throw new Error("Order expiry must be a future millisecond timestamp");
    const { sym, name, asset, szDecimals } = await this.market(t.coin);
    const spot = this.isSpot(t.coin);
    const type = spot ? "spot" : "perp";
    const isBuy = t.side === "buy";

    let px: string;
    let tif = t.tif ?? "Gtc";
    if (t.kind === "market") {
      const dex = name.includes(":") ? name.split(":")[0]! : "";
      const mids = await this.info.allMids(dex);
      // Mid prices key spot pairs by their "@index" id, except a few early pairs that keep their name.
      const mid = Number(mids[spot ? (sym.getSpotPairId(name) ?? name) : name]);
      if (!mid) throw new Error(`no mid price for ${t.coin}`);
      const slip = (t.slippageBps ?? 50) / 10_000;
      px = formatPrice(isBuy ? mid * (1 + slip) : mid * (1 - slip), szDecimals, type);
      tif = "Ioc";
    } else {
      if (!t.limitPx) throw new Error("limit order without a price");
      px = formatPrice(t.limitPx, szDecimals, type);
    }
    const s = formatSize(t.size, szDecimals);
    const orders = [{ a: asset, b: isBuy, p: px, s, r: t.reduceOnly ?? false, t: { limit: { tif } }, ...(t.clientOrderId ? { c: t.clientOrderId } : {}) }];
    const trigger = (triggerPx: number, tpsl: "tp" | "sl") => {
      const p = formatPrice(triggerPx, szDecimals, type);
      return { a: asset, b: !isBuy, p, s, r: true, t: { trigger: { isMarket: true, triggerPx: p, tpsl } } };
    };
    if (t.takeProfitPx) orders.push(trigger(t.takeProfitPx, "tp") as never);
    if (t.stopLossPx) orders.push(trigger(t.stopLossPx, "sl") as never);
    const grouping = orders.length > 1 ? ("normalTpsl" as const) : ("na" as const);
    const fee = spot ? this.opts.spotFee : this.opts.perpFee;
    return { orders, grouping, builder: { b: this.opts.builder, f: fee }, fee };
  }

  async place(t: Ticket) {
    const { orders, grouping, builder, fee } = await this.build(t);
    await this.ensureApproved(fee);
    return this.ex.order(
      { orders, grouping, builder } as Parameters<ExchangeClient["order"]>[0],
      { ...(this.opts.vaultAddress ? { vaultAddress: this.opts.vaultAddress } : {}), ...(t.expiresAfter !== undefined ? { expiresAfter: t.expiresAfter } : {}) },
    );
  }

  cancelByCloid(coin: string, cloid: Hex) {
    if (!/^0x[0-9a-f]{32}$/i.test(cloid)) throw new Error("clientOrderId must be 128-bit hex");
    return this.market(coin).then(({ asset }) =>
      this.ex.cancelByCloid({ cancels: [{ asset, cloid }] }, this.opts.vaultAddress ? { vaultAddress: this.opts.vaultAddress } : undefined));
  }

  cancel(coin: string, oid: number) {
    return this.market(coin).then(({ asset }) =>
      this.ex.cancel({ cancels: [{ a: asset, o: oid }] }, this.opts.vaultAddress ? { vaultAddress: this.opts.vaultAddress } : undefined));
  }
}
