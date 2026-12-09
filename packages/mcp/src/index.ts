import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Perpimons } from "@perpimons/sdk";
import { z } from "zod";

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

// The SDK's message names its own method; an agent needs the tool that does the same.
const fail = (e: unknown) => ({
  isError: true,
  ...text(e instanceof Error ? e.message.replace("call approveFee()", "use the fee_approve tool") : String(e)),
});

const run =
  <A>(fn: (args: A) => Promise<unknown>) =>
  async (args: A) => {
    try {
      return text(await fn(args));
    } catch (e) {
      return fail(e);
    }
  };

/**
 * Six tools over the SDK. The account's key lives in the server's environment and never reaches the model; every
 * write the model asks for is signed here.
 */
export function createServer(pm: Pick<Perpimons, "pet" | "hatch" | "approveFee" | "order" | "medicine" | "leaderboard">) {
  const server = new McpServer({ name: "perpimons", version: "0.1.0" });

  server.registerTool(
    "pet_get",
    {
      description: "Read a Perpimons pet: health (margin), mood (drawdown), days on the road, mining multiplier, and past deaths. Defaults to this server's own account.",
      inputSchema: { address: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().describe("Any Hyperliquid address") },
      annotations: { readOnlyHint: true },
    },
    run(({ address }) => pm.pet(address)),
  );

  server.registerTool(
    "pet_hatch",
    {
      description: "Hatch a pet for this server's Hyperliquid account. Needs the builder fee approved first; approve it with the fee argument. The agent flag is permanent.",
      inputSchema: {
        agent: z.boolean().default(true).describe("Mark the pet as raised by a trading bot or AI agent"),
        fee: z.number().int().min(1).max(100).optional().describe("Approve the builder fee first, in tenths of a basis point (30 = 0.03%)"),
      },
    },
    run(async ({ agent, fee }) => {
      if (fee) await pm.approveFee(fee);
      return pm.hatch({ agent });
    }),
  );

  server.registerTool(
    "fee_approve",
    {
      description: "Approve the Perpimons builder fee for this account on Hyperliquid. Needed once before trading or hatching.",
      inputSchema: { fee: z.number().int().min(1).max(100).default(30).describe("Maximum fee in tenths of a basis point (30 = 0.03%)") },
    },
    run(({ fee }) => pm.approveFee(fee)),
  );

  server.registerTool(
    "trade_place",
    {
      description: "Place an order on Hyperliquid for this account through the Perpimons builder code. Market orders are IOC limits a bounded distance through the mid.",
      inputSchema: {
        coin: z.string().describe("Market, e.g. ETH, BTC, xyz:NVDA"),
        side: z.enum(["buy", "sell"]),
        size: z.number().positive().describe("Size in the coin's units"),
        kind: z.enum(["market", "limit"]).default("market"),
        limitPx: z.number().positive().optional(),
        reduceOnly: z.boolean().optional(),
        takeProfitPx: z.number().positive().optional(),
        stopLossPx: z.number().positive().optional(),
        slippageBps: z.number().int().min(1).max(500).optional(),
      },
      annotations: { destructiveHint: true },
    },
    run((t) => pm.order(t)),
  );

  server.registerTool(
    "medicine_set",
    {
      description:
        "Set a medicine rule: when health falls to the trigger, cut positions by the given share with reduce-only orders that rest on Hyperliquid. Arms medicine first if it is not armed.",
      inputSchema: {
        triggerHealthPct: z.number().min(5).max(60).describe("Health at which to cut, in percent"),
        reducePct: z.number().min(5).max(100).describe("Share of the position to cut, in percent"),
        target: z.enum(["largest", "all"]).default("largest"),
      },
    },
    run(async ({ triggerHealthPct, reducePct, target }) => {
      const pet = await pm.pet();
      if (!pet.current?.medicineArmed) await pm.medicine.arm();
      return pm.medicine.set({ triggerHealthBps: Math.round(triggerHealthPct * 100), reduceBps: Math.round(reducePct * 100), target });
    }),
  );

  server.registerTool(
    "leaderboard",
    {
      description: "Perpimons boards: the oldest pets alive, the highest levels, pets raised by agents, those alive a full year, and the graveyard.",
      inputSchema: { which: z.enum(["oldest", "level", "agents", "enduring", "graveyard"]).default("agents"), limit: z.number().int().min(1).max(100).default(25) },
      annotations: { readOnlyHint: true },
    },
    run(({ which, limit }) => pm.leaderboard(which, limit)),
  );

  return server;
}
