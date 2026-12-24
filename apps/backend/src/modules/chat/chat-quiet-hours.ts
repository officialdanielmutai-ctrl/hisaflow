/**
 * Quiet hours are stored as minutes since midnight in Africa/Nairobi
 * (EAT = UTC+3, no daylight saving). Kenya has no DST so a fixed +3h shift is
 * exact all year; this keeps the check deterministic without a tz library.
 */
export function eatMinutesOfDay(now: Date): number {
  const shifted = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/**
 * True when `now` falls inside [start, end) in EAT. `start > end` means the
 * window crosses midnight (e.g. 22:00 → 07:00). Missing/equal bounds = no quiet.
 */
export function isQuietTime(
  now: Date,
  start?: number | null,
  end?: number | null,
): boolean {
  if (
    start === null ||
    start === undefined ||
    end === null ||
    end === undefined ||
    start === end
  ) {
    return false;
  }
  const minute = eatMinutesOfDay(now);
  if (start < end) return minute >= start && minute < end;
  return minute >= start || minute < end;
}
