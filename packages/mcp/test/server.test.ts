import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";

type SdkClient = Parameters<typeof createServer>[0];

async function connect(pm: Partial<SdkClient>) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(pm as SdkClient).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
}

const body = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as { text: string }[])[0]!.text;

describe("mcp server", () => {
  test("exposes six tools and marks reads and trades for the host", async () => {
    const client = await connect({});
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["fee_approve", "leaderboard", "medicine_set", "pet_get", "pet_hatch", "trade_place"]);
    expect(tools.find((t) => t.name === "pet_get")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "trade_place")!.annotations?.destructiveHint).toBe(true);
  });

  test("reads a pet for the address it is given", async () => {
    let asked: string | undefined;
    const client = await connect({ pet: async (address?: string) => { asked = address; return { petId: 7 } as never; } });
    const result = await client.callTool({ name: "pet_get", arguments: { address: "0x00000000000000000000000000000000000000a1" } });
    expect(asked).toBe("0x00000000000000000000000000000000000000a1");
    expect(JSON.parse(body(result))).toEqual({ petId: 7 });
  });

  test("arms medicine before setting the first rule, and converts percentages to basis points", async () => {
    const calls: unknown[] = [];
    const client = await connect({
      pet: async () => ({ current: { medicineArmed: false } }) as never,
      medicine: {
        arm: async () => { calls.push("arm"); },
        set: async (rule: unknown) => { calls.push(rule); return { ok: true }; },
      } as never,
    });
    await client.callTool({ name: "medicine_set", arguments: { triggerHealthPct: 20, reducePct: 50 } });
    expect(calls).toEqual(["arm", { triggerHealthBps: 2_000, reduceBps: 5_000, target: "largest" }]);
  });

  test("approves the builder fee before hatching when a fee is given", async () => {
    const calls: unknown[] = [];
    const client = await connect({
      approveFee: async (fee?: number) => { calls.push(["fee", fee]); return {} as never; },
      hatch: async (input: unknown) => { calls.push(["hatch", input]); return { petId: 1 } as never; },
    });
    await client.callTool({ name: "pet_hatch", arguments: { fee: 30 } });
    expect(calls).toEqual([["fee", 30], ["hatch", { agent: true }]]);
  });

  test("rejects malformed input before reaching the client", async () => {
    let called = false;
    const client = await connect({ pet: async () => { called = true; return {} as never; } });
    const result = await client.callTool({ name: "pet_get", arguments: { address: "not-an-address" } });
    expect(result.isError).toBe(true);
    expect(called).toBe(false);
  });

  test("approves the builder fee, and points a trade without one at that tool", async () => {
    const fees: unknown[] = [];
    const client = await connect({
      approveFee: async (fee?: number) => { fees.push(fee); return {} as never; },
      order: async () => { throw new Error("Approve the builder fee first: call approveFee()."); },
    });
    await client.callTool({ name: "fee_approve", arguments: {} });
    expect(fees).toEqual([30]);
    const result = await client.callTool({ name: "trade_place", arguments: { coin: "ETH", side: "buy", size: 1 } });
    expect(body(result)).toBe("Approve the builder fee first: use the fee_approve tool.");
  });

  test("returns a client failure as a tool error instead of throwing", async () => {
    const client = await connect({ leaderboard: async () => { throw new Error("The Perpimons API did not answer."); } });
    const result = await client.callTool({ name: "leaderboard", arguments: {} });
    expect(result.isError).toBe(true);
    expect(body(result)).toBe("The Perpimons API did not answer.");
  });
});
