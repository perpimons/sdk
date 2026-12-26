# @perpimons/hl

> **Previous implementation only.** This exchange client cannot route Phoenix orders.
> [Play practice](https://perpimons.com/game.html) or [read about Phoenix fees](https://perpimons.com/stats#fees).

The Hyperliquid side of Perpimons: public account reads under a shared rate budget, the daily builder fill files that
settle each day's points, and order routing with the Perpimons builder code.

## What is in it

| Export | Description |
|---|---|
| `Info` | Reads Hyperliquid's info API with timeouts, typed errors and a `WeightBudget`, so several callers can share one rate limit. |
| `PublicSource` | Everything a pet needs from one account: positions, margin mode, spot balances and recent fills. |
| `fetchBuilderFills`, `builderFileUrl`, `parseBuilderCsv`, `feesByUser` | Download, decompress and parse a day's builder fill file, and total each account's builder fees. |
| `decompressFrame` | The LZ4 frame decoder the builder files need, with checksum verification. |
| `Router` | Places and cancels orders with the builder code attached, including take-profit and stop-loss legs. Spot pairs can be named (`HYPE/USDC`) or given by id (`@107`). |
| `Markets` | Market metadata: asset ids, size decimals and price rules. |
| `approveBuilderFee`, `approveAgent` | Signs the approvals an account gives a builder or an API wallet. |
| `networkFrom` | Reads `mainnet` or `testnet` from configuration. Unset means `testnet`; any other value throws. |

## Notes

Hyperliquid returns at most the 10,000 most recent fills for an account (`FILLS_CAP`). If an account may have traded
more than that since your last read, verify its fills from another source before relying on them.

Network calls time out: `Info` retries timeouts, dropped connections, 429 and 5xx responses with backoff, then throws
an `InfoError` (status 0 when no response arrived). `fetchBuilderFills` waits 60 seconds by default.

`Ticket.clientOrderId` takes a 128-bit hex client order ID, and `expiresAfter` a future millisecond timestamp that
bounds when Hyperliquid may accept the order. It does not limit how long an accepted order rests; cancel a tracked
order with `Router.cancelByCloid`.

The tests replay recorded Hyperliquid responses and builder files, so they run without network access.
