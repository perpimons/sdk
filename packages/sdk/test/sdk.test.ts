import { describe, expect, test } from "bun:test";
import { requestDomain, requestTypes, type RequestContext, type SignedRequest } from "@perpimons/core";
import { verifyTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Perpimons, PerpimonsError } from "../src/index.ts";

const wallet = privateKeyToAccount(generatePrivateKey());
const config = { builder: "0x44C6E0f53ab7a4De6A0829E3732f4A86c265E556", perpFee: 30, spotFee: 100, approvedTenthsBps: 30, network: "testnet" };
const context: RequestContext = { chainId: 99901, registry: "0x00000000000000000000000000000000000000c0", genesis: 1_800_000_000, target: "fork", network: "testnet" };

function api() {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(new URL(url).pathname);
    return Response.json({ result: { data: config } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

test("without a network set, the client signs for the API's", async () => {
  const { fetch } = api();
  expect(await new Perpimons({ wallet, api: "http://x", fetch }).network()).toBe("testnet");
});

test("a client set to another network than the API's refuses before signing anything", async () => {
  const { fetch } = api();
  const pm = new Perpimons({ wallet, api: "http://x", fetch, network: "mainnet" });
  const e = await pm.network().catch((x) => x);
  expect(e).toBeInstanceOf(PerpimonsError);
  expect(e.message).toBe("This Perpimons API serves Hyperliquid testnet, but the client is set to mainnet.");
  await expect(pm.approveFee()).rejects.toBeInstanceOf(PerpimonsError);
});

test("the trade config is read once a minute, not on every call", async () => {
  const { fetch, calls } = api();
  const pm = new Perpimons({ wallet, api: "http://x", fetch });
  await pm.network();
  await pm.config();
  expect(calls).toEqual(["/trpc/trade.config"]);
});

test("medicine fetches the deployment context and signs its v2 domain", async () => {
  const calls: string[] = [];
  let request: SignedRequest | undefined;
  const fetch = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/trpc/medicine.context") return Response.json({ result: { data: context } });
    request = JSON.parse(String(init?.body)).request;
    return Response.json({ result: { data: { ruleId: 1 } } });
  }) as typeof globalThis.fetch;
  const pm = new Perpimons({ wallet, api: "http://x", fetch, network: "testnet" });
  await pm.medicine.set({ triggerHealthBps: 2_000, reduceBps: 2_500 });
  expect(calls).toEqual(["/trpc/medicine.context", "/trpc/medicine.set"]);
  expect(await verifyTypedData({
    address: wallet.address,
    domain: requestDomain(context),
    types: requestTypes,
    primaryType: "Request",
    message: { account: request!.account, action: request!.action, payload: request!.payload, issuedAt: BigInt(request!.issuedAt) },
    signature: request!.signature,
  })).toBe(true);
});

test.each(["arm", "set", "delete"] as const)("medicine.%s refuses an HL network mismatch before signing", async (action) => {
  let signatures = 0;
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(new URL(url).pathname);
    return Response.json({ result: { data: context } });
  }) as typeof globalThis.fetch;
  const signer = { ...wallet, signTypedData: async () => { signatures++; return "0x" as const; } };
  const pm = new Perpimons({ wallet: signer, api: "http://x", fetch, network: "mainnet" });
  const call = () => action === "arm" ? pm.medicine.arm() : action === "set" ? pm.medicine.set({ triggerHealthBps: 2_000, reduceBps: 2_500 }) : pm.medicine.delete(1);
  await expect(call()).rejects.toBeInstanceOf(PerpimonsError);
  expect(signatures).toBe(0);
  expect(calls).toEqual(["/trpc/medicine.context"]);
});

test.each([
  { ...context, chainId: 0 },
  { ...context, registry: "0x0000000000000000000000000000000000000000" },
  { ...context, genesis: undefined },
  { ...context, target: undefined },
  { ...context, network: undefined },
])("medicine refuses to sign with an incomplete or invalid context", async (invalid) => {
  let signatures = 0;
  const signer = { ...wallet, signTypedData: async () => { signatures++; return "0x" as const; } };
  const fetch = (async () => Response.json({ result: { data: invalid } })) as unknown as typeof globalThis.fetch;
  const pm = new Perpimons({ wallet: signer, api: "http://x", fetch });
  await expect(pm.medicine.delete(1)).rejects.toThrow("Invalid medicine");
  expect(signatures).toBe(0);
});

describe("hatch", () => {
  const domain = { name: "Perpimons", version: "1", chainId: 99901, verifyingContract: "0x00000000000000000000000000000000000000c0" };
  const types = { Hatch: [{ name: "hlAccount", type: "address" }, { name: "owner", type: "address" }, { name: "agent", type: "bool" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] };
  const soon = () => String(Math.floor(Date.now() / 1000) + 600);

  function server(message: Record<string, unknown>, network = "testnet") {
    let relayed = false;
    const fetch = (async (url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith("trade.config")) return Response.json({ result: { data: { ...config, network } } });
      if (path.endsWith("pet.hatchRequest")) return Response.json({ result: { data: { domain, types, message } } });
      relayed = true;
      return Response.json({ result: { data: { petId: 1, tx: "0x01" } } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, relayed: () => relayed };
  }

  test("signs a request for this account and relays it", async () => {
    const api = server({ hlAccount: wallet.address, owner: wallet.address, agent: true, nonce: "0", deadline: soon() });
    expect(await new Perpimons({ wallet, api: "http://x", fetch: api.fetch }).hatch({ agent: true })).toEqual({ petId: 1, tx: "0x01" });
    expect(api.relayed()).toBe(true);
  });

  test.each([
    ["another account", { hlAccount: "0x0000000000000000000000000000000000000001" }],
    ["another owner", { owner: "0x0000000000000000000000000000000000000001" }],
    ["a different agent flag", { agent: false }],
    ["an expired deadline", { deadline: "1" }],
    ["a deadline days away", { deadline: String(Math.floor(Date.now() / 1000) + 3 * 86_400) }],
  ])("refuses to sign a request for %s", async (_, change) => {
    const api = server({ hlAccount: wallet.address, owner: wallet.address, agent: true, nonce: "0", deadline: soon(), ...change });
    const error = await new Perpimons({ wallet, api: "http://x", fetch: api.fetch }).hatch({ agent: true }).catch((e: PerpimonsError) => e);
    expect(error).toBeInstanceOf(PerpimonsError);
    expect(api.relayed()).toBe(false);
  });

  test("refuses before signing when the API serves another network", async () => {
    const api = server({ hlAccount: wallet.address, owner: wallet.address, agent: true, nonce: "0", deadline: soon() }, "mainnet");
    const error = await new Perpimons({ wallet, network: "testnet", api: "http://x", fetch: api.fetch }).hatch({ agent: true }).catch((e: PerpimonsError) => e);
    expect((error as PerpimonsError).status).toBe(409);
    expect(api.relayed()).toBe(false);
  });
});

test("an API that never answers times out with the cause attached", async () => {
  const fetch = ((_: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof globalThis.fetch;
  const error = await new Perpimons({ wallet, api: "http://x", fetch, timeoutMs: 20 }).leaderboard().catch((e: PerpimonsError) => e);
  expect(error).toBeInstanceOf(PerpimonsError);
  expect((error as PerpimonsError).status).toBe(0);
  expect((error as PerpimonsError).cause).toBeDefined();
});

describe("configuration from the API", () => {
  const serve = (data: unknown) => (async () => Response.json({ result: { data } })) as unknown as typeof globalThis.fetch;

  test.each([
    ["an unknown network", { ...config, network: "devnet" }],
    ["no network", { ...config, network: undefined }],
    ["a malformed builder", { ...config, builder: "0x123" }],
    ["a negative fee", { ...config, perpFee: -1 }],
  ])("refuses %s before anything is signed", async (_, data) => {
    const error = await new Perpimons({ wallet, api: "http://x", fetch: serve(data) }).network().catch((e: PerpimonsError) => e);
    expect((error as PerpimonsError).status).toBe(502);
  });

  test("an order on the wrong network reports the network, not the fee", async () => {
    const error = await new Perpimons({ wallet, network: "mainnet", api: "http://x", fetch: serve(config) }).order({ coin: "ETH", side: "buy", size: 1 }).catch((e: PerpimonsError) => e);
    expect((error as PerpimonsError).status).toBe(409);
  });

  test("the client's own network option is checked when it is created", () => {
    expect(() => new Perpimons({ wallet, network: "devnet" as never })).toThrow("network must be mainnet or testnet");
  });

  test("bad arguments are refused before reaching the API", async () => {
    const pm = new Perpimons({ wallet, api: "http://x", fetch: serve(config) });
    expect(((await pm.pet("not-an-address").catch((e) => e)) as PerpimonsError).status).toBe(400);
    expect(((await pm.leaderboard("agents", 0).catch((e) => e)) as PerpimonsError).status).toBe(400);
  });
});
