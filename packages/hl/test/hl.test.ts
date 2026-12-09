import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BudgetExhausted, WeightBudget, baseWeight, itemWeight } from "../src/budget.ts";
import { builderFileUrl, feesByUser, fetchBuilderFills, parseBuilderCsv } from "../src/builder.ts";
import { agentName, feeRatePercent } from "../src/exchange.ts";
import { Info, InfoError } from "../src/info.ts";
import { Lz4Error, decompressFrame, xxh32 } from "../src/lz4.ts";
import { Markets } from "../src/market.ts";
import { networkFrom } from "../src/net.ts";

const fx = (f: string) => join(import.meta.dir, "fixtures/builder", f);

describe("lz4", () => {
  test("xxh32 reference vectors", () => {
    expect(xxh32(new Uint8Array())).toBe(0x02cc5d05);
    expect(xxh32(new TextEncoder().encode("abc"))).toBe(0x32d153ff);
    expect(xxh32(new TextEncoder().encode("Nobody inspects the spammish repetition"))).toBe(0xe2293b2f);
  });

  test("decodes the small daily file", () => {
    const out = new TextDecoder().decode(decompressFrame(readFileSync(fx("day.csv.lz4"))));
    expect(out).toBe(readFileSync(fx("day.csv"), "utf8"));
  });

  test.each(["big-linked.csv.lz4", "big-independent.csv.lz4"])("decodes multi-block frame %s", (name) => {
    const out = decompressFrame(readFileSync(fx(name)));
    const sha = createHash("sha256").update(out).digest("hex");
    expect(sha).toBe(readFileSync(fx("big.csv.sha256"), "utf8").trim());
  });

  test("refuses corrupt input", () => {
    const bytes = new Uint8Array(readFileSync(fx("day.csv.lz4")));
    bytes[bytes.length - 10]! ^= 0xff;
    expect(() => decompressFrame(bytes)).toThrow(Lz4Error);
    expect(() => decompressFrame(new Uint8Array([1, 2, 3, 4, 5, 6, 7]))).toThrow("not an LZ4 frame");
  });

  /** A one-block frame, optionally declaring a content size in its header. */
  function frame(block: number[], raw: boolean, contentSize?: number) {
    const header = [0x40 | (contentSize === undefined ? 0 : 0x08), 0x40];
    if (contentSize !== undefined) header.push(contentSize & 0xff, (contentSize >>> 8) & 0xff, 0, 0, 0, 0, 0, 0);
    const n = block.length;
    const size = [n & 0xff, (n >>> 8) & 0xff, 0, raw ? 0x80 : 0];
    return Uint8Array.from([0x04, 0x22, 0x4d, 0x18, ...header, (xxh32(Uint8Array.from(header)) >>> 8) & 0xff, ...size, ...block, 0, 0, 0, 0]);
  }

  test("refuses malformed blocks with an Lz4Error instead of a range error", () => {
    expect(new TextDecoder().decode(decompressFrame(frame([0x50, ...new TextEncoder().encode("hello")], false)))).toBe("hello");
    expect(() => decompressFrame(frame([0xf0], false))).toThrow("length runs past the block");
    expect(() => decompressFrame(frame([0x10, 0x61, 0x01], false))).toThrow("match offset runs past the block");
  });

  test("checks the declared content size", () => {
    expect(() => decompressFrame(frame([...new TextEncoder().encode("hello")], true, 10))).toThrow("content size does not match");
    expect(new TextDecoder().decode(decompressFrame(frame([...new TextEncoder().encode("hello")], true, 5)))).toBe("hello");
  });
});

describe("builder file", () => {
  const fills = parseBuilderCsv(readFileSync(fx("day.csv"), "utf8"));

  test("parses every row", () => {
    expect(fills.length).toBe(49);
    expect(fills[0]).toMatchObject({ coin: "BTC", side: "B", px: "59706", sz: "0.00176", builderFee: 105_082n, twapId: 0 });
    expect(fills[0]!.time).toBe(Date.UTC(2026, 11, 2, 0, 0, 46));
  });

  test("sums fees per user", () => {
    const by = feesByUser(fills);
    let total = 0n;
    let n = 0;
    for (const v of by.values()) {
      total += v.fees;
      n += v.fills;
    }
    expect(n).toBe(fills.length);
    expect(total).toBe(fills.reduce((s, f) => s + f.builderFee, 0n));
  });

  test("rejects a missing column and a short row", () => {
    expect(() => parseBuilderCsv("time,user\n1,2\n")).toThrow("missing column");
    const header = "time,user,coin,side,px,sz,builder_fee";
    expect(() => parseBuilderCsv(`${header}\n2026-12-02T00:00:00Z,0x1,BTC,Bid,1,1\n`)).toThrow("has 6 cells");
  });

  test("builder file URL lowercases the address", () => {
    expect(builderFileUrl("0xABCDEF0000000000000000000000000000000001", "20261202")).toBe(
      "https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/0xabcdef0000000000000000000000000000000001/20261202.csv.lz4",
    );
  });

  test("a 403 means no file", async () => {
    const res = await fetchBuilderFills("0x0", "20261202", { fetch: (async () => new Response("denied", { status: 403 })) as never });
    expect(res).toBeNull();
  });

  test("fetches and decodes through fetch", async () => {
    const body = readFileSync(fx("day.csv.lz4"));
    const res = await fetchBuilderFills("0x0", "20261202", {
      fetch: (async () => new Response(body, { status: 200, headers: { "last-modified": "Thu, 03 Dec 2026 04:44:41 GMT" } })) as never,
    });
    expect(res!.fills.length).toBe(49);
    expect(res!.lastModified).toContain("2026");
  });
});

describe("budget", () => {
  test("request weight by type and response size", () => {
    expect(baseWeight("clearinghouseState")).toBe(2);
    expect(baseWeight("userFillsByTime")).toBe(20);
    expect(baseWeight("userRole")).toBe(60);
    expect(itemWeight("userFillsByTime", 45)).toBe(2);
    expect(itemWeight("clearinghouseState", 45)).toBe(0);
  });

  test("waits when the bucket is empty", async () => {
    let now = 0;
    const slept: number[] = [];
    const b = new WeightBudget(60, () => now, async (ms) => {
      slept.push(ms);
      now += ms;
    });
    await b.take(60);
    await b.take(2);
    expect(slept.length).toBe(1);
    expect(slept[0]).toBe(2_000);
    b.charge(10);
    expect(Math.round(b.available())).toBe(-10);
  });

  test("gives up instead of waiting past its longest wait", async () => {
    let now = 0;
    const b = new WeightBudget(60, () => now, async (ms) => void (now += ms), 5_000);
    await b.take(60);
    await b.take(4);
    await expect(b.take(20)).rejects.toBeInstanceOf(BudgetExhausted);
    expect(now).toBe(4_000);
  });
});

/** Answers each request with the next scripted status; a 200 carries `body`. */
function scripted(statuses: number[], body: unknown = []) {
  const calls: { type: string; signal: AbortSignal | null | undefined }[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    calls.push({ type: JSON.parse(String(init.body)).type, signal: init.signal });
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? JSON.stringify(body) : "busy", { status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("info", () => {
  test("retries 5xx and 429, and a 429 slows the whole budget", async () => {
    const { fetch, calls } = scripted([502, 429, 200], { ok: 1 });
    const budget = new WeightBudget(600, () => 0);
    const info = new Info({ network: "testnet", fetch, budget, retryMs: 1 });
    expect(await info.request<{ ok: number }>({ type: "allMids" })).toEqual({ ok: 1 });
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.signal instanceof AbortSignal)).toBe(true);
    expect(budget.available()).toBe(600 - 3 * 2 - 100);
  });

  test("gives up after three retries and never retries a 4xx", async () => {
    const down = scripted([503, 503, 503, 503, 200]);
    await expect(new Info({ network: "testnet", fetch: down.fetch, retryMs: 1 }).request({ type: "meta" })).rejects.toBeInstanceOf(InfoError);
    expect(down.calls).toHaveLength(4);
    const bad = scripted([422]);
    await expect(new Info({ network: "testnet", fetch: bad.fetch, retryMs: 1 }).request({ type: "meta" })).rejects.toThrow("failed with 422");
    expect(bad.calls).toHaveLength(1);
  });

  test("a hung request times out, is retried, then surfaces as an InfoError with status 0", async () => {
    let attempts = 0;
    const fetch = ((_url: string, init: RequestInit) => {
      attempts++;
      return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    }) as unknown as typeof globalThis.fetch;
    const error = (await new Info({ network: "testnet", fetch, timeoutMs: 20, retryMs: 1 }).request({ type: "meta" }).catch((e) => e)) as InfoError;
    expect(error).toBeInstanceOf(InfoError);
    expect(error.status).toBe(0);
    expect(error.cause).toBeDefined();
    expect(attempts).toBe(4);
  });

  test("network names are strict", () => {
    expect(networkFrom("mainnet")).toBe("mainnet");
    expect(networkFrom(undefined)).toBe("testnet");
    expect(() => networkFrom("Mainnet")).toThrow("unknown Hyperliquid network");
    expect(() => networkFrom("")).toThrow();
  });
});

describe("markets", () => {
  const meta = (collateralToken: number) => ({
    universe: [
      { name: "BTC", szDecimals: 5, maxLeverage: 40, marginTableId: 56 },
      { name: "DOGE", szDecimals: 0, maxLeverage: 10, marginTableId: 10 },
    ],
    marginTables: [[56, { description: "tiered 40x", marginTiers: [{ lowerBound: "0.0", maxLeverage: 40 }, { lowerBound: "150000000.0", maxLeverage: 20 }] }]],
    collateralToken,
  });

  test("reads tiers and collateral per dex from meta, once an hour", async () => {
    let now = 0;
    const asked: string[] = [];
    const info = { meta: async (dex = "") => (asked.push(dex), meta(dex === "" ? 0 : 360)) } as unknown as Info;
    const m = new Markets(info, () => now);
    const o = await m.options(["xyz"]);
    expect(o.tiers("", "BTC")).toEqual([{ lowerBound: 0, maxLeverage: 40 }, { lowerBound: 150_000_000, maxLeverage: 20 }]);
    expect(o.tiers("", "DOGE")).toBeUndefined();
    expect(o.collateralOf("xyz")).toBe(360);
    expect(o.collateralOf("")).toBe(0);
    await m.options(["xyz"]);
    expect(asked.sort()).toEqual(["", "xyz"]);
    now += 3_600_001;
    await m.options([]);
    expect(asked).toHaveLength(3);
  });
});

describe("fees and agents", () => {
  test("percent strings", () => {
    expect(feeRatePercent(30)).toBe("0.03%");
    expect(feeRatePercent(100)).toBe("0.1%");
    expect(feeRatePercent(1_000)).toBe("1%");
    expect(feeRatePercent(1)).toBe("0.001%");
    expect(() => feeRatePercent(1.5)).toThrow();
  });

  test("agent name carries expiry", () => {
    expect(agentName("perpimons", 1_800_000_000_000)).toBe("perpimons valid_until 1800000000000");
  });
});
