import { signRequest, type RequestContext } from "@perpimons/core";
import { Router, approveAgent, approveBuilderFee, exchangeFor, type Network, type Ticket } from "@perpimons/hl";
import { isAddress, type Address, type Hex, type LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export type { Ticket };

export interface PerpimonsOptions {
  /** The Hyperliquid account's main wallet. It signs the fee approval, the hatch and medicine requests. */
  wallet: LocalAccount;
  /** Private key of an API wallet the main wallet has approved. When set, it signs orders instead of the main wallet. */
  tradingKey?: Hex;
  /** The Hyperliquid network to sign for. Defaults to the API's; when set, it must match the API's or nothing is signed. */
  network?: Network;
  /** Base URL. Defaults to `PERPIMONS_API`, then http://localhost:3101. */
  api?: string;
  /** How long to wait for each API call. Defaults to 15 seconds. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface Death {
  at: number;
  coin: string;
  direction: "long" | "short";
  leverage: number | null;
  method: "market" | "backstop";
  partial: boolean;
  onChain: boolean;
}

export interface Pet {
  petId: number;
  account: string;
  owner: string;
  agent: boolean;
  bornAt: number;
  diedAt: number | null;
  streak: number;
  level: number;
  peakLevel: number;
  stage: number;
  enduring: boolean;
  healthBps: number | null;
  moodBps: number | null;
  /** Null once the pet has died. */
  nextMultiplierBps: number | null;
  medicineArmed: boolean;
  faith: "unsworn" | "cog" | "temple" | "tranquil";
  death: Death | null;
}

export interface Rule {
  triggerHealthBps: number;
  reduceBps: number;
  target?: "largest" | "all";
  maxSlippageBps?: number;
  design?: "trigger" | "poll";
}

export type Board = "oldest" | "level" | "graveyard" | "agents" | "enduring";

export interface TradeConfig {
  builder: Address;
  perpFee: number;
  spotFee: number;
  approvedTenthsBps: number;
  network: Network;
}

/** `status` is the API's HTTP status, or 0 when the API did not answer at all. */
export class PerpimonsError extends Error {
  override name = "PerpimonsError";

  constructor(
    message: string,
    readonly status: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** A hatch request is valid for minutes; refuse to sign one that claims to stay valid longer than this. */
const MAX_HATCH_DEADLINE_S = 3_600;

const NETWORKS: readonly Network[] = ["mainnet", "testnet"];
const fee = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000;

export class Perpimons {
  readonly address: Address;
  private readonly api: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private cfg?: { at: number; value: Promise<TradeConfig> };
  private router?: { key: string; value: Router };

  constructor(private readonly o: PerpimonsOptions) {
    if (o.network !== undefined && !NETWORKS.includes(o.network)) throw new PerpimonsError(`network must be mainnet or testnet, not ${o.network}`, 400);
    this.address = o.wallet.address;
    this.api = (o.api || process.env.PERPIMONS_API || "http://localhost:3101").replace(/\/$/, "");
    this.fetch = o.fetch ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 15_000;
  }

  private async call<T>(path: string, input: unknown, method: "GET" | "POST" = "GET"): Promise<T> {
    const url = method === "GET" ? `${this.api}/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input ?? {}))}` : `${this.api}/trpc/${path}`;
    const res = await this.fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? JSON.stringify(input) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((cause) => {
      throw new PerpimonsError(`The Perpimons API at ${this.api} did not answer.`, 0, { cause });
    });
    const body = (await res.json().catch(() => ({}))) as { result?: { data: T }; error?: { message?: string }; message?: string };
    if (!res.ok || !body.result) throw new PerpimonsError(body.error?.message ?? body.message ?? `Perpimons API answered ${res.status}`, res.status);
    return body.result.data;
  }

  /** Builder address, network, the Perpimons fees and this account's approved fee (fees in tenths of a basis point). Cached for a minute. */
  config(): Promise<TradeConfig> {
    if (this.cfg && Date.now() - this.cfg.at < 60_000) return this.cfg.value;
    // The configuration decides which network the wallet signs for and which builder it pays, so it is checked here.
    const value = this.call<TradeConfig>("trade.config", { address: this.address }).then((c) => {
      if (!NETWORKS.includes(c.network) || !isAddress(c.builder) || !fee(c.perpFee) || !fee(c.spotFee) || !fee(c.approvedTenthsBps)) {
        throw new PerpimonsError("The API returned an invalid trade configuration; nothing was signed.", 502);
      }
      return c;
    });
    this.cfg = { at: Date.now(), value };
    value.catch(() => (this.cfg = undefined));
    return value;
  }

  /** The Hyperliquid network this client signs for. Refuses when the options name a different one than the API serves. */
  async network(): Promise<Network> {
    const { network } = await this.config();
    this.assertNetwork(network);
    return network;
  }

  private assertNetwork(network: Network) {
    if (this.o.network && this.o.network !== network) {
      throw new PerpimonsError(`This Perpimons API serves Hyperliquid ${network}, but the client is set to ${this.o.network}.`, 409);
    }
  }

  private async signMedicineRequest(action: string, payload: unknown) {
    const context = await this.call<RequestContext>("medicine.context", {});
    this.assertNetwork(context.network);
    return signRequest(this.o.wallet, this.address, context, action, payload);
  }

  /** Approves the Perpimons builder fee up to `tenthsBps` (30 is 0.03%). Signed by the main wallet. */
  async approveFee(tenthsBps = 30) {
    const { builder } = await this.config();
    const network = await this.network();
    this.cfg = undefined;
    return approveBuilderFee(exchangeFor(network, this.o.wallet), builder, tenthsBps);
  }

  /**
   * Hatches a pet for this account. `agent` marks it as raised by a bot or AI agent, for good. The request comes from
   * the API, so it is checked against what was asked for before the wallet signs it.
   */
  async hatch(opts: { agent?: boolean; owner?: Address } = {}): Promise<{ petId: number; tx: Hex }> {
    const agent = opts.agent ?? false;
    await this.network();
    const req = await this.call<{ domain: { name?: string }; types: { Hatch?: unknown }; message: { hlAccount: Address; owner: Address; agent: boolean; nonce: string; deadline: string } }>("pet.hatchRequest", {
      address: this.address,
      owner: opts.owner,
      agent,
    });
    const owner = (opts.owner ?? this.address).toLowerCase();
    const deadline = Number(req.message.deadline);
    const now = Date.now() / 1000;
    if (
      req.domain.name !== "Perpimons" || !req.types.Hatch || req.message.hlAccount.toLowerCase() !== this.address.toLowerCase()
      || req.message.owner.toLowerCase() !== owner || req.message.agent !== agent
      || !(deadline > now && deadline <= now + MAX_HATCH_DEADLINE_S)
    ) {
      throw new PerpimonsError("The API returned a hatch request that does not match this account and these options; nothing was signed.", 502);
    }
    const signature = await this.o.wallet.signTypedData({
      domain: req.domain,
      types: req.types,
      primaryType: "Hatch",
      message: { ...req.message, hlAccount: this.address, agent, nonce: BigInt(req.message.nonce), deadline: BigInt(req.message.deadline) },
    } as never);
    return this.call("pet.hatch", { address: this.address, owner: req.message.owner, agent, nonce: req.message.nonce, deadline: req.message.deadline, signature }, "POST");
  }

  /** An account's current pet and the relics it left behind. Defaults to this account. */
  pet(address: string = this.address) {
    if (!isAddress(address)) return Promise.reject(new PerpimonsError(`${address} is not an address`, 400));
    return this.call<{ current: Pet | null; relics: Pet[] }>("pet.get", { address });
  }

  /** Places an order through the builder code at the Perpimons fee, or the approved fee if that is lower. Market unless `kind` says limit. */
  async order(order: Omit<Ticket, "kind"> & { kind?: Ticket["kind"] }) {
    const t: Ticket = { kind: "market", ...order };
    const network = await this.network();
    const cfg = await this.config();
    if (cfg.approvedTenthsBps === 0) throw new PerpimonsError("Approve the builder fee first: call approveFee().", 412);
    const perpFee = Math.min(cfg.perpFee, cfg.approvedTenthsBps);
    const spotFee = Math.min(cfg.spotFee, cfg.approvedTenthsBps);
    // One router per configuration, so market metadata loads once rather than on every order.
    const key = `${network}:${cfg.builder}:${perpFee}:${spotFee}`;
    if (this.router?.key !== key) {
      const wallet = this.o.tradingKey ? privateKeyToAccount(this.o.tradingKey) : this.o.wallet;
      this.router = { key, value: new Router({ network, user: this.address, wallet, builder: cfg.builder, perpFee, spotFee }) };
    }
    return this.router.value.place(t);
  }

  readonly medicine = {
    list: () => this.call<(Rule & { ruleId: number; active: boolean })[]>("medicine.list", { address: this.address }),

    /**
     * Arms medicine: Perpimons mints a fresh agent, the main wallet approves it on Hyperliquid, and the API confirms
     * Hyperliquid lists it. Needed once before the first rule, and again after a revoke.
     */
    arm: async (): Promise<Address> => {
      const request = await this.signMedicineRequest("medicine.agent", {});
      const a = await this.call<{ address: Address; agentName: string; validUntil: string }>("medicine.agent", { request }, "POST");
      const name = a.agentName.replace(/ valid_until \d+$/, "");
      await approveAgent(exchangeFor(await this.network(), this.o.wallet), a.address, name, new Date(a.validUntil).getTime());
      await this.call("medicine.confirm", { address: this.address, agent: a.address }, "POST");
      return a.address;
    },

    set: async (rule: Rule) => {
      const full = { target: "largest", maxSlippageBps: 100, design: "trigger", ...rule };
      const request = await this.signMedicineRequest("medicine.set", full);
      return this.call<Rule & { ruleId: number }>("medicine.set", { request, rule: full }, "POST");
    },

    delete: async (ruleId: number) => {
      const request = await this.signMedicineRequest("medicine.delete", { ruleId });
      return this.call<{ ok: boolean }>("medicine.delete", { request, ruleId }, "POST");
    },
  };

  leaderboard(which: Board = "agents", limit = 25) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return Promise.reject(new PerpimonsError("limit must be a whole number from 1 to 100", 400));
    return this.call<{ rank: number; petId: number; account: string; agent: boolean; streak: number; level: number; stage: number; death: Death | null }[]>("board", { which, limit });
  }
}
