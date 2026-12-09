import { concat, encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

export interface Leaf {
  epoch: number;
  petId: bigint;
  owner: Address;
  points: bigint;
}

/** keccak256(bytes.concat(keccak256(abi.encode(epoch, petId, owner, points)))), matching SurvivalMiner. */
export function leafHash(l: Leaf): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }],
      [BigInt(l.epoch), l.petId, l.owner, l.points],
    ),
  );
  return keccak256(inner);
}

export interface StateLeaf {
  epoch: number;
  petId: bigint;
  streakDays: number;
  level: number;
  peakLevel: number;
  healthBps: number;
  moodBps: number;
}

/** The pet-state leaf PetRegistry.syncPet checks. */
export function stateLeafHash(l: StateLeaf): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint256" }, { type: "uint32" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }],
      [BigInt(l.epoch), l.petId, l.streakDays, l.level, l.peakLevel, l.healthBps, l.moodBps],
    ),
  );
  return keccak256(inner);
}

/** Root of zero leaves. The registry accepts it; no proof can match it. */
export const EMPTY_ROOT: Hex = `0x${"0".repeat(64)}`;

const hashPair = (a: Hex, b: Hex): Hex => (a.toLowerCase() < b.toLowerCase() ? keccak256(concat([a, b])) : keccak256(concat([b, a])));

/**
 * Binary tree with commutative pair hashing, so OpenZeppelin's MerkleProof.verify accepts its proofs. Leaves are
 * sorted by hash first, which makes the root independent of input order.
 */
export class MerkleTree {
  readonly layers: Hex[][];
  private readonly index = new Map<string, number>();

  constructor(hashes: Hex[]) {
    if (hashes.length === 0) throw new Error("empty tree");
    const sorted = [...hashes].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
    for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) throw new Error("duplicate leaf");
    this.layers = [sorted];
    sorted.forEach((h, i) => this.index.set(h.toLowerCase(), i));
    while (this.layers.at(-1)!.length > 1) {
      const prev = this.layers.at(-1)!;
      const next: Hex[] = [];
      for (let i = 0; i < prev.length; i += 2) next.push(i + 1 < prev.length ? hashPair(prev[i]!, prev[i + 1]!) : prev[i]!);
      this.layers.push(next);
    }
  }

  get root(): Hex {
    return this.layers.at(-1)![0]!;
  }

  proof(hash: Hex): Hex[] {
    let idx = this.index.get(hash.toLowerCase());
    if (idx === undefined) throw new Error("leaf not in tree");
    const proof: Hex[] = [];
    for (const layer of this.layers.slice(0, -1)) {
      const sib = idx ^ 1;
      if (sib < layer.length) proof.push(layer[sib]!);
      idx >>= 1;
    }
    return proof;
  }
}

export function verify(proof: Hex[], root: Hex, leaf: Hex): boolean {
  return proof.reduce((h, p) => hashPair(h, p), leaf).toLowerCase() === root.toLowerCase();
}
