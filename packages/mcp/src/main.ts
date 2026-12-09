#!/usr/bin/env bun
// MCP server over stdio. HL_KEY is the Hyperliquid account's main wallet key; HL_TRADING_KEY, if set, the private key of
// an approved API wallet that signs orders instead. PERPIMONS_API points at the Perpimons API. HL_NETWORK, if set, must match the API's network.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Perpimons } from "@perpimons/sdk";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createServer } from "./index.ts";

const isKey = (k: string | undefined): k is Hex => /^0x[0-9a-fA-F]{64}$/.test(k ?? "");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const key = process.env.HL_KEY;
if (!isKey(key)) fail("Set HL_KEY to the Hyperliquid account's main wallet key: 0x followed by 64 hex characters.");
const tradingKey = process.env.HL_TRADING_KEY;
if (tradingKey !== undefined && !isKey(tradingKey)) fail("HL_TRADING_KEY must be 0x followed by 64 hex characters.");
const network = process.env.HL_NETWORK;
if (network !== undefined && network !== "mainnet" && network !== "testnet") fail("HL_NETWORK must be mainnet or testnet; leave it unset to follow the API.");

const pm = new Perpimons({ wallet: privateKeyToAccount(key), tradingKey, network, api: process.env.PERPIMONS_API });

await createServer(pm).connect(new StdioServerTransport());
