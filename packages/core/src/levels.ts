/** Streak days at which a pet gains a level. Early levels come fast so a new pet visibly grows in its first week. */
export const LEVEL_DAYS = [1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 90, 120, 180, 270, 365, 500, 730, 1000] as const;

export function levelFor(streak: number): number {
  let l = 0;
  for (const d of LEVEL_DAYS) if (streak >= d) l++;
  return l;
}

/** Six life stages by days on the road. Stage 0 is the egg. Stage names and art are left to the client. */
export const STAGE_DAYS = [0, 1, 7, 30, 90, 365] as const;

export function stageFor(streak: number): 0 | 1 | 2 | 3 | 4 | 5 {
  let s = 0;
  for (let i = 0; i < STAGE_DAYS.length; i++) if (streak >= STAGE_DAYS[i]!) s = i;
  return s as 0 | 1 | 2 | 3 | 4 | 5;
}

/** A pet alive a full year on the road. Its own board and look; no extra mining. */
export const isEnduring = (streak: number) => streak >= 365;
