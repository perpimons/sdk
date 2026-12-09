// Runs under Node against the installed tarballs, never the workspace sources.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { epochOf, leafHash } from "@perpimons/core";
import { Info } from "@perpimons/hl";
import { createServer } from "@perpimons/mcp";
import { Perpimons } from "@perpimons/sdk";

const exported = { epochOf, leafHash, Info, createServer, Perpimons };
for (const [name, value] of Object.entries(exported)) {
  if (typeof value !== "function") throw new Error(`${name} is not exported as a function`);
}
if (epochOf(86_400, 0) !== 1) throw new Error("epochOf gave the wrong day");

const client = new Client({ name: "pack-check", version: "0.0.0" });
await client.connect(new StdioClientTransport({
  command: "node_modules/.bin/perpimons-mcp",
  env: { PATH: process.env.PATH, HL_KEY: `0x${"11".repeat(32)}`, PERPIMONS_API: "http://127.0.0.1:9" },
}));
const { tools } = await client.listTools();
await client.close();
if (tools.length !== 6) throw new Error(`The MCP server listed ${tools.length} tools, expected 6`);
console.log(`Node ${process.version}: all four packages load; perpimons-mcp lists ${tools.map((t) => t.name).join(", ")}`);
