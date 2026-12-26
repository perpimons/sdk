# Perpimons SDK

> **Previous implementation only.** These packages cannot place Phoenix orders or transact with the Solana game.
> [Play practice](https://perpimons.com/game.html) or [read about Phoenix fees](https://perpimons.com/stats#fees).

[![CI](https://github.com/perpimons/sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/perpimons/sdk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

These TypeScript packages document the earlier Hyperliquid integration. Its API, signatures and fee
approvals apply only to that integration. Use local fixtures and test accounts when exploring this code.

| Package | What it does |
|---|---|
| [`@perpimons/sdk`](packages/sdk) | A client for the Perpimons API: hatch a pet, read pets and leaderboards, trade through the builder code (the tag that adds the Perpimons fee to Hyperliquid orders) and set medicine rules (automatic protective stops). |
| [`@perpimons/mcp`](packages/mcp) | An MCP server that gives an AI agent six tools over the SDK. The account's key never reaches the model. |
| [`@perpimons/core`](packages/core) | The game rules: account health, daily points, survival streaks, levels and the Merkle leaves the contracts verify. |
| [`@perpimons/hl`](packages/hl) | A Hyperliquid client: rate-budgeted account reads, builder fill files and order routing with the builder code. |

The corresponding Solidity contracts are in [perpimons/contracts](https://github.com/perpimons/contracts).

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

## Check a sample result

The earlier [client](packages/sdk) and [agent tools](packages/mcp) require a compatible legacy API.
To explore the scoring logic without an API, use the [core package](packages/core) and test fixtures.
Given a day's points and EVM owners, this example computes the root that the Solidity registry expects.

```ts
import { EMPTY_ROOT, MerkleTree, leafHash } from "@perpimons/core";

// `day` is one fixture with its epoch number and its pets, each with petId, owner and points.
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
