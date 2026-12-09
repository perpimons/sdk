import { expect, spyOn, test } from "bun:test";
import type { ExchangeClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import { Router } from "../src/exchange.ts";
import { Info } from "../src/info.ts";

const wallet = privateKeyToAccount(`0x${"1".repeat(64)}`);
const vault = "0x2222222222222222222222222222222222222222" as const;
const builder = "0x3333333333333333333333333333333333333333" as const;
const cloid = `0x${"a".repeat(32)}` as const;

test.each([undefined, vault])("placement and both cancellation methods share account context (%s)", async (vaultAddress) => {
  const info = new Info({ network: "testnet", fetch: (async () => Response.json(100)) as unknown as typeof fetch });
  const router = new Router({ network: "testnet", wallet, user: vaultAddress ?? wallet.address, builder, perpFee: 30, spotFee: 100, vaultAddress, info });
  const internals = router as unknown as { ex: ExchangeClient; converter: () => Promise<unknown> };
  internals.converter = async () => ({ getAssetId: () => 4, getSzDecimals: () => 4, getSymbolBySpotPairId: () => undefined });
  const place = spyOn(internals.ex, "order").mockResolvedValue({} as never);
  const cancel = spyOn(internals.ex, "cancel").mockResolvedValue({} as never);
  const cancelByCloid = spyOn(internals.ex, "cancelByCloid").mockResolvedValue({} as never);
  const expiresAfter = Date.now() + 15_000;
  try {
    await router.place({ coin: "ETH", side: "buy", size: 0.01, kind: "limit", limitPx: 2000, clientOrderId: cloid, expiresAfter });
    await router.cancel("ETH", 42);
    await router.cancelByCloid("ETH", cloid);
    const context = vaultAddress ? { vaultAddress } : undefined;
    expect(place.mock.calls[0]?.[1]).toEqual({ ...context, expiresAfter });
    expect(cancel).toHaveBeenCalledWith({ cancels: [{ a: 4, o: 42 }] }, context);
    expect(cancelByCloid).toHaveBeenCalledWith({ cancels: [{ asset: 4, cloid }] }, context);
  } finally {
    place.mockRestore();
    cancel.mockRestore();
    cancelByCloid.mockRestore();
  }
});

test("spot market orders price from the pair's @index mid, whichever way the pair is named", async () => {
  const mids = { "@107": "40", "PURR/USDC": "0.2", ETH: "3000" };
  const info = new Info({ network: "testnet", fetch: (async () => Response.json(mids)) as unknown as typeof fetch });
  const router = new Router({ network: "testnet", wallet, user: wallet.address, builder, perpFee: 30, spotFee: 100, info });
  const pairs: Record<string, string> = { "HYPE/USDC": "@107", "PURR/USDC": "PURR/USDC" };
  (router as unknown as { converter: () => Promise<unknown> }).converter = async () => ({
    getAssetId: (name: string) => (name in pairs ? 10_107 : name === "ETH" ? 1 : undefined),
    getSzDecimals: () => 2,
    getSpotPairId: (name: string) => pairs[name],
    getSymbolBySpotPairId: (id: string) => Object.keys(pairs).find((name) => pairs[name] === id),
  });
  for (const coin of ["HYPE/USDC", "@107"]) {
    const { orders } = await router.build({ coin, side: "buy", size: 1, kind: "market", slippageBps: 100 });
    expect(orders[0]!.p).toBe("40.4");
  }
  expect((await router.build({ coin: "PURR/USDC", side: "sell", size: 1, kind: "market", slippageBps: 100 })).orders[0]!.p).toBe("0.198");
  await expect(router.build({ coin: "@999", side: "buy", size: 1, kind: "market" })).rejects.toThrow("unknown market @999");
});
