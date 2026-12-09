import { hexToBytes, keccak256, type Hex } from "viem";

/**
 * A creature's fixed look, a pure function of the account address and the pet's generation (how many pets the account
 * raised before it). Life stage, health and mood are not traits: they come from the account and change.
 */
export interface Traits {
  /** Index into a palette of eight paints. */
  paint: number;
  trim: number;
  fin: 0 | 1 | 2 | 3;
  portLeft: boolean;
  topHole: boolean;
  stripes: 0 | 1 | 2;
  /** 0 to 1: how worn the helmet looks. */
  wear: number;
  /** 0 to 1: tilt of the head at rest. */
  tilt: number;
  /** Eye bar width as a share of the screen, 0.35 to 0.75. */
  eyeWidth: number;
  seed: number;
}

// Palette sizes a renderer must provide; changing them changes every pet's look.
const PAINT_COUNT = 8;
const TRIM_COUNT = 6;

export function traits(address: string, generation = 0): Traits {
  const a = address.toLowerCase() as Hex;
  const b = hexToBytes(keccak256(generation === 0 ? a : (`${a}${generation.toString(16).padStart(8, "0")}` as Hex)));
  const u = (i: number) => b[i]! / 255;
  return {
    paint: b[0]! % PAINT_COUNT,
    trim: b[1]! % TRIM_COUNT,
    fin: (b[2]! % 4) as Traits["fin"],
    portLeft: b[3]! % 2 === 0,
    topHole: b[4]! % 3 !== 0,
    stripes: (b[5]! % 3) as Traits["stripes"],
    wear: u(6),
    tilt: u(7),
    eyeWidth: 0.35 + 0.4 * u(8),
    seed: (b[9]! << 16) | (b[10]! << 8) | b[11]!,
  };
}

/**
 * Lineage: each trait comes from the fallen parent with probability `bps` / 10,000 (at most 30% by contract), decided
 * per trait from the child's own seed so the result is stable.
 */
export function inherit(child: Traits, parent: Traits, bps: number): Traits {
  if (bps <= 0) return child;
  const roll = hexToBytes(keccak256(`0x${child.seed.toString(16).padStart(8, "0")}ff` as Hex));
  const keys = Object.keys(child) as (keyof Traits)[];
  const out = { ...child } as Record<keyof Traits, Traits[keyof Traits]>;
  keys.forEach((k, i) => {
    if (k === "seed") return;
    if ((roll[i]! / 256) * 10_000 < bps) out[k] = parent[k];
  });
  return out as unknown as Traits;
}

/** Level shown for a pet that inherited: its own plus the inherited share of the parent's peak. Display only; points ignore it. */
export function shownLevel(level: number, parentPeak: number, bps: number): number {
  return level + Math.floor((parentPeak * bps) / 10_000);
}

/** The look of one pet: its own generation's traits, with any inheritance from the pet it replaced. */
export function petTraits(account: string, generation: number, lineage?: { parentGeneration: number; bps: number } | null): Traits {
  const own = traits(account, generation);
  return lineage ? inherit(own, traits(account, lineage.parentGeneration), lineage.bps) : own;
}
