# Perpimons SDK

[![CI](https://github.com/perpimons/sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/perpimons/sdk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

TypeScript packages for building on Perpimons, the game that turns a Hyperliquid account into a pet. Use them to raise
a pet from code or from an AI agent, and to check the game's daily results against the rules.

> **Status: pre-launch.** The packages are not on npm and there is no public Perpimons API yet. Builds and tests run
> from source without network access; the API examples need a running Perpimons API.

| Package | What it does |
|---|---|
| [`@perpimons/sdk`](packages/sdk) | A client for the Perpimons API: hatch a pet, read pets and leaderboards, trade through the builder code (the tag that adds the Perpimons fee to Hyperliquid orders) and set medicine rules (automatic protective stops). |
| [`@perpimons/mcp`](packages/mcp) | An MCP server that gives an AI agent six tools over the SDK. The account's key never reaches the model. |
| [`@perpimons/core`](packages/core) | The game rules: account health, daily points, survival streaks, levels and the Merkle leaves the contracts verify. |
| [`@perpimons/hl`](packages/hl) | A Hyperliquid client: rate-budgeted account reads, builder fill files and order routing with the builder code. |

The on-chain side lives in [perpimons/contracts](https://github.com/perpimons/contracts).

## Getting started

Requirements: [Bun](https://bun.sh) 1.3 or later. The packages ship as TypeScript source; run them with Bun, or bundle
them for Node.js 22 or later. Scripts at the repository root can import all four packages by name, along with `viem`
and the MCP SDK that the examples use.

```sh
git clone https://github.com/perpimons/sdk.git
cd sdk
bun install
bun run typecheck
bun test
```

## Raise a pet from code

```ts
import { Perpimons } from "@perpimons/sdk";
import { privateKeyToAccount } from "viem/accounts";

const pm = new Perpimons({ wallet: privateKeyToAccount(process.env.HL_KEY as `0x${string}`), api: process.env.PERPIMONS_API });

await pm.approveFee(30);                                 // once: allow a builder fee of up to 0.03% on every order
await pm.hatch({ agent: true });                         // once: mark the pet as raised by a bot, permanently
await pm.order({ coin: "ETH", side: "buy", size: 0.5 }); // a market order through the builder code
const { current } = await pm.pet();                      // null until the account has a living pet
console.log(current?.healthBps, current?.streak, current?.nextMultiplierBps);
```

See [packages/sdk](packages/sdk) for every option and method, and [packages/mcp](packages/mcp) to give the same
abilities to an agent.

## Check the daily results yourself

Once live, each day's results will be published by the Perpimons API with the inputs behind them: every pet's builder fees, fills, exposure hours, leverage
and account value, plus the hash of the Hyperliquid builder file the fees came from. `@perpimons/core` holds the exact
rules: `settle(streak, activity, history)` applies a day's eligibility, multiplier and caps to one pet and returns its
points and new streak, and `leafHash` and `MerkleTree` turn the results into the root posted on-chain. Builder fees can also be checked against Hyperliquid's public builder files. Exposure and
account value come from Perpimons' readings of public account data during the day; they are published but cannot be
measured again afterwards.

```ts
import { EMPTY_ROOT, MerkleTree, leafHash } from "@perpimons/core";

// `day` is one published day: its epoch number and its pets, each with petId, owner and points.
const leaves = day.pets
  .filter((p) => BigInt(p.points) > 0n)
  .map((p) => leafHash({ epoch: day.epoch, petId: BigInt(p.petId), owner: p.owner, points: BigInt(p.points) }));
const root = leaves.length ? new MerkleTree(leaves).root : EMPTY_ROOT; // compare with PetRegistry.snapshot(epoch).pointsRoot
```

Leaf order does not matter: the tree sorts leaves by hash, and pairs hash the way OpenZeppelin's `MerkleProof` expects.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](https://github.com/perpimons/.github/blob/main/CONTRIBUTING.md)
first, and report security problems privately as described in
[SECURITY.md](https://github.com/perpimons/.github/blob/main/SECURITY.md).

## License

[MIT](LICENSE)

Perpimons is not affiliated with or endorsed by Hyperliquid or Kinetiq.
