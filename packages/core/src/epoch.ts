export const EPOCH_SECONDS = 86_400;

/** Epochs are 24 h by block.timestamp, closing 00:00 UTC. `genesis` must itself be a 00:00 UTC timestamp. */
export function epochOf(tsSec: number, genesis: number): number {
  if (tsSec < genesis) throw new RangeError("timestamp before genesis");
  return Math.floor((tsSec - genesis) / EPOCH_SECONDS);
}

export function epochStart(epoch: number, genesis: number): number {
  return genesis + epoch * EPOCH_SECONDS;
}

export function epochEnd(epoch: number, genesis: number): number {
  return genesis + (epoch + 1) * EPOCH_SECONDS;
}

/** YYYYMMDD of the UTC day an epoch covers, the key of Hyperliquid's daily builder file. */
export function epochDay(epoch: number, genesis: number): string {
  return new Date(epochStart(epoch, genesis) * 1000).toISOString().slice(0, 10).replaceAll("-", "");
}
