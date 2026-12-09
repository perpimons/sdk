/**
 * A pet's faith is read from how it was raised, never chosen: the share of its life spent with medicine armed. It
 * changes looks and leaderboards only, never mining. Ids are stable; names are left to the client.
 */
export type Faith = "unsworn" | "cog" | "temple" | "tranquil";

export const FAITH_MIN_DAYS = 7;
export const TRANQUIL_MIN_DAYS = 30;

export function faithOf(armedShare: number, daysAlive: number): Faith {
  if (daysAlive < FAITH_MIN_DAYS) return "unsworn";
  if (armedShare >= 0.6) return "cog";
  if (armedShare <= 0.4) return "temple";
  return daysAlive >= TRANQUIL_MIN_DAYS ? "tranquil" : "unsworn";
}

/** Share of [from, to) covered by any of the intervals, which may overlap or be open-ended (`end` null). */
export function armedShare(intervals: { start: number; end: number | null }[], from: number, to: number): number {
  if (to <= from) return 0;
  const clipped = intervals
    .map((i) => [Math.max(from, i.start), Math.min(to, i.end ?? to)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let covered = 0;
  let cur: [number, number] | null = null;
  for (const [a, b] of clipped) {
    if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else {
      if (cur) covered += cur[1] - cur[0];
      cur = [a, b];
    }
  }
  if (cur) covered += cur[1] - cur[0];
  return covered / (to - from);
}
