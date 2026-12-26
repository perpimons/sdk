# @perpimons/core

> **Previous implementation only.** These EVM proofs cannot verify Solana claims.
> [Play practice](https://perpimons.com/game.html) or [see how daily results would work](https://perpimons.com/stats#epochs).

Pure TypeScript functions for calculating account health, daily points and the Merkle leaves verified
by the Solidity contracts. Recomputing results requires the original inputs.

## Modules

| Module | Covers |
|---|---|
| `health` | An account's health from its margin: the worst bucket across cross margin, isolated positions and portfolio margin. |
| `view` | A pet's account read as one: the main account and its sub-accounts together. |
| `samples` | The readings taken through a day and the exposure time they add up to. |
| `points` | Daily eligibility and points: builder fees paid, scaled by the survival streak multiplier and its caps. |
| `levels` | Levels and life stages by days survived. |
| `death` | Finding the liquidation that ended a pet in an account's fills. |
| `epoch` | Day boundaries. Each day is one UTC calendar day, counted from the deployment's genesis. |
| `merkle` | Points and state leaves, and a Merkle tree whose proofs OpenZeppelin's `MerkleProof` accepts. |
| `request` | EIP-712 signed requests bound to one deployment and Hyperliquid network. Each carries its issue time; servers refuse requests older than `REQUEST_MAX_AGE_S`. |
| `traits`, `faith` | A pet's fixed look from its account, and its faith: a look and leaderboard trait set by how long medicine was armed. Neither affects rewards. |
| `decimal`, `account` | Exact decimal parsing and the minimal shapes of Hyperliquid's info responses. |

Fees and points are integers in micro-USD (`1_000_000n` is one dollar of builder fees), so they are exact and
reproducible. Account values and notionals are plain USD numbers.

## Example

```ts
import { epochOf, leafHash, levelFor } from "@perpimons/core";

const genesis = 1_798_761_600;                          // a deployment's genesis: 00:00 UTC, 1 January 2027
const epoch = epochOf(genesis + 3 * 86_400 + 600, genesis); // 3: ten minutes into the fourth day
console.log(levelFor(30));                              // the level of a pet that has survived 30 days
console.log(leafHash({ epoch, petId: 1n, owner: "0x1111111111111111111111111111111111111111", points: 1_500_000n }));
```

The test suite pins these rules against recorded Hyperliquid accounts and liquidations, with property-based tests of
the sampling and points rules.
