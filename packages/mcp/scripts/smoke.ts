// Launches the MCP server over stdio the way an agent host does, lists its tools and reads the agents board.
//   PERPIMONS_API=http://localhost:3101 bun packages/mcp/scripts/smoke.ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { generatePrivateKey } from "viem/accounts";
import { join } from "node:path";

const transport = new StdioClientTransport({
  command: "bun",
  args: [join(import.meta.dir, "../src/main.ts")],
  env: { ...process.env, HL_KEY: generatePrivateKey(), HL_NETWORK: "testnet" } as Record<string, string>,
});
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log(`tools: ${tools.map((t) => t.name).join(", ")}`);
const board = await client.callTool({ name: "leaderboard", arguments: { which: "agents", limit: 3 } });
console.log((board.content as { text: string }[])[0]!.text.slice(0, 400));
await client.close();
if (board.isError) process.exit(1);
