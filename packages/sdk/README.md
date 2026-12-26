# @perpimons/sdk

> **Previous implementation only.** This client uses the earlier API and cannot place Phoenix orders.
> [Play practice](https://perpimons.com/game.html) or [review the planned live costs](https://perpimons.com/hatch#live).

A client for the Perpimons API. It hatches an account's pet, reads pets and boards, places Hyperliquid orders through
the Perpimons builder code and manages medicine rules. Hatches, fee approvals and medicine rules are signed locally by
the account's main wallet, and orders by that wallet or an API wallet you configure. The exception is medicine: its
stops are placed by an agent key Perpimons holds (see "Medicine and its agent key").

Use a compatible test API and disposable accounts. See the [root README](../../README.md) for setup.

## Read without signing

Reads need no funded wallet. A throwaway key is enough:

```ts
import { Perpimons } from "@perpimons/sdk";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const pm = new Perpimons({ wallet: privateKeyToAccount(generatePrivateKey()), api: process.env.PERPIMONS_API });
console.log(await pm.pet("0x1111111111111111111111111111111111111111"));
```

[`examples/read.ts`](examples/read.ts) does the same for a pet, the agents board and the trade configuration:

```sh
PERPIMONS_API=https://api.example.com bun packages/sdk/examples/read.ts [address]
```

## Example for the earlier testnet

```ts
import { Perpimons } from "@perpimons/sdk";
import { privateKeyToAccount } from "viem/accounts";

const pm = new Perpimons({
  wallet: privateKeyToAccount(process.env.HL_KEY as `0x${string}`),
  api: process.env.PERPIMONS_API,
  network: "testnet",
});

await pm.approveFee(30);                                 // legacy fee limit in tenths of a basis point
await pm.hatch({ agent: true });                         // once: mark the pet as raised by a bot, permanently
await pm.order({ coin: "ETH", side: "buy", size: 0.5 }); // a market order through the builder code
await pm.medicine.arm();                                 // once, before the first medicine rule
await pm.medicine.set({ triggerHealthBps: 2_000, reduceBps: 5_000, target: "largest" });
```

## Options

| Option | Description |
|---|---|
| `wallet` | The account's main wallet, a viem `LocalAccount`. Signs the fee approval, the hatch and medicine requests. |
| `tradingKey` | An API wallet the main wallet has approved on Hyperliquid. When set, it signs orders instead. |
| `api` | The Perpimons API base URL. Defaults to `PERPIMONS_API`, then `http://localhost:3101`. |
| `timeoutMs` | How long to wait for each API call. Defaults to 15 seconds. |
| `network` | `mainnet` or `testnet`. Leave it unset to follow the API. When set, it must match the API's network or the client refuses before signing anything. If the API reports any other network, the client refuses to sign. |
| `fetch` | A custom `fetch`, for tests. |

## Methods

| Method | Description |
|---|---|
| `config()` | Builder address, the legacy fees, the fee this account has approved, and the network. Cached for a minute. |
| `network()` | The Hyperliquid network the client signs for. |
| `approveFee(tenthsBps = 30)` | Approves a Hyperliquid builder fee limit in tenths of a basis point. The legacy default is 30. One approval covers perps and spot. Spot buys have no builder fee. |
| `hatch({ agent?, owner? })` | Signs the hatch and has the API relay it; the relayer pays the gas. The client checks the request is for this account, owner and agent flag, with a deadline under an hour away, before signing. |
| `pet(address?)` | The current pet and past relics of this or any account. |
| `order(ticket)` | Places an order at the legacy API's configured fee, or the approved fee if that is lower. `kind` defaults to `market`; `limit` takes `limitPx` and `tif`. Tickets also accept `clientOrderId` and an `expiresAfter` deadline. |
| `medicine.arm()` | Asks Perpimons for a medicine agent key, approves it on Hyperliquid with the main wallet and confirms it. Needed before the first rule. |
| `medicine.set(rule)` | When health falls to `triggerHealthBps`, cut positions by `reduceBps`. `target` is `largest` (default) or `all`; `maxSlippageBps` defaults to 100; `design` is `trigger` (default, a stop resting on Hyperliquid) or `poll` (the Perpimons service watches health and cuts positions itself, so it depends on that service staying up). |
| `medicine.list()`, `medicine.delete(ruleId)` | List or remove rules. |
| `leaderboard(which = "agents", limit = 25)` | A board: `oldest`, `level`, `agents`, `enduring` or `graveyard`. |

## Medicine and its agent key

Hyperliquid lets an approved agent key place and cancel orders on the account, though not withdraw funds. The
Perpimons service holds the medicine agent key and uses it to place the reduce-only stops your rules describe. Remove
the agent on Hyperliquid's API page at any time to revoke it; deleting your rules alone does not cancel stops already
resting on Hyperliquid.

## Errors

API failures throw `PerpimonsError` with the API's message and an HTTP-style `status`: `0` when the API could not be
reached or did not answer in time, `400` for an invalid address, limit or network option, `412` when the builder fee is not approved, `409` when the client's network does not match the API's,
`502` when the API returned a trade configuration or hatch request that fails the client's checks, and the API's own
status otherwise.
Calls to Hyperliquid itself (orders, approvals) throw the errors of
[`@nktkas/hyperliquid`](https://github.com/nktkas/hyperliquid) or `InfoError` from `@perpimons/hl`.

## Medicine signatures

Medicine requests are EIP-712 messages whose domain binds the chain ID, registry, deployment, chain target and
Hyperliquid network, so a signature for one deployment cannot be replayed on another. The client fetches that context
from the configured API before signing, so only point it at an API you trust.
