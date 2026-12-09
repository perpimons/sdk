import { equity, exposure, positions, type Position, type RawAccount } from "./account.ts";
import { health, type Bucket, type HealthOptions } from "./health.ts";

/** A pet's account read as one: the master and its sub-accounts. Health is the worst bucket anywhere. */
export interface PetReading {
  healthBps: number;
  worst: (Bucket & { account: string }) | null;
  equity: number;
  net: number;
  gross: number;
  positions: (Position & { account: string })[];
}

export function readPet(accounts: { user: string; account: RawAccount }[], opts?: HealthOptions): PetReading {
  let worst: PetReading["worst"] = null;
  let healthBps = 10_000;
  let eq = 0;
  const ps: PetReading["positions"] = [];
  for (const { user, account } of accounts) {
    const h = health(account, opts);
    if (h.worst && (worst === null || h.bps < healthBps)) worst = { ...h.worst, account: user };
    healthBps = Math.min(healthBps, h.bps);
    eq += equity(account);
    for (const p of positions(account)) ps.push({ ...p, account: user });
  }
  const e = exposure(ps);
  return { healthBps, worst, equity: eq, net: e.net, gross: e.gross, positions: ps };
}

/** Coins whose position shrank or closed between two readings, keyed `account|coin`. */
export function shrunk(before: PetReading["positions"], after: PetReading["positions"]): string[] {
  const now = new Map(after.map((p) => [`${p.account}|${p.coin}`, p.size]));
  const out: string[] = [];
  for (const p of before) {
    const k = `${p.account}|${p.coin}`;
    const s = now.get(k) ?? 0;
    if (Math.sign(s) !== Math.sign(p.size) || Math.abs(s) < Math.abs(p.size)) out.push(k);
  }
  return out;
}
