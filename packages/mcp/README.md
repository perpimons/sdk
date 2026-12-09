# @perpimons/mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent raise a Perpimons pet for the Hyperliquid
account it trades. It wraps [`@perpimons/sdk`](../sdk). The account's key stays in the server's environment and never
reaches the model; every write the model asks for is signed inside the server.

The package is not yet published to npm. Run it from this repository (see the [root README](../../README.md)).

## Tools

| Tool | Effect |
|---|---|
| `pet_get` | Reads a pet: health, mood, days survived, reward multiplier and past deaths. Read-only. |
| `leaderboard` | Reads a board: oldest, highest level, agent-raised, a full year alive, or fallen pets. Read-only. |
| `fee_approve` | Approves the Perpimons builder fee for the account on Hyperliquid. Needed once before trading. |
| `pet_hatch` | Hatches the account's pet, approving the builder fee first when a fee is given. |
| `trade_place` | Places a Hyperliquid order through the Perpimons builder code. |
| `medicine_set` | Sets a medicine rule (an automatic protective stop). The first call approves an agent key, held by Perpimons, that can place and cancel orders on the account. |

The other four sign operations for the configured account. Use your agent host's approval settings to decide which
calls need a human to confirm them.

## Configure an agent host

The server speaks MCP over stdio. Most hosts take a configuration like this:

```json
{
  "mcpServers": {
    "perpimons": {
      "command": "bun",
      "args": ["/path/to/sdk/packages/mcp/src/main.ts"],
      "env": {
        "HL_KEY": "0x...",
        "HL_NETWORK": "testnet",
        "PERPIMONS_API": "https://api.example.com"
      }
    }
  }
}
```

| Variable | Required | Meaning |
|---|---|---|
| `HL_KEY` | Yes | The Hyperliquid account's main wallet key. |
| `HL_TRADING_KEY` | No | An approved API wallet that signs orders instead of the main wallet. |
| `HL_NETWORK` | No | `mainnet` or `testnet`. When set, signing is refused if the API serves another network. |
| `PERPIMONS_API` | No | The Perpimons API base URL. Defaults to `http://localhost:3101`. |

Keep keys in the host's secret storage and never pass them as command-line arguments. Running `bun link` in
`packages/mcp` also installs the server as a `perpimons-mcp` command.

To check the server end to end, launch it the way a host would, list its tools and read a board. This needs a running
Perpimons API; none is public yet.

```sh
PERPIMONS_API=https://api.example.com bun packages/mcp/scripts/smoke.ts
```

## Use it from code

`createServer(client)` returns the server for any client that implements the SDK methods it uses, which is how the
tests run it against a stub:

```ts
import { createServer } from "@perpimons/mcp";
import { Perpimons } from "@perpimons/sdk";

const server = createServer(new Perpimons({ wallet, api }));
```
