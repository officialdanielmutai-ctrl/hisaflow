import { eatMinutesOfDay, isQuietTime } from './chat-quiet-hours';

// 2026-12-24 19:30 UTC = 22:30 EAT (UTC+3).
const at = (utcHour: number, utcMinute = 0) =>
  new Date(Date.UTC(2026, 11, 24, utcHour, utcMinute));

describe('chat quiet hours (Africa/Nairobi)', () => {
  it('converts UTC to EAT minutes of day', () => {
    expect(eatMinutesOfDay(at(19, 30))).toBe(22 * 60 + 30);
    expect(eatMinutesOfDay(at(0, 0))).toBe(3 * 60);
  });

  it('matches a window that crosses midnight', () => {
    // 22:00 → 07:00
    expect(isQuietTime(at(19, 30), 22 * 60, 7 * 60)).toBe(true); // 22:30 EAT
    expect(isQuietTime(at(2, 0), 22 * 60, 7 * 60)).toBe(true); // 05:00 EAT
    expect(isQuietTime(at(7, 0), 22 * 60, 7 * 60)).toBe(false); // 10:00 EAT
    expect(isQuietTime(at(11, 0), 22 * 60, 7 * 60)).toBe(false); // 14:00 EAT
  });

  it('matches a daytime window without wrapping', () => {
    expect(isQuietTime(at(9, 0), 12 * 60, 14 * 60)).toBe(true); // 12:00 EAT (start inclusive)
    expect(isQuietTime(at(10, 0), 12 * 60, 14 * 60)).toBe(true); // 13:00 EAT
    expect(isQuietTime(at(10, 59), 12 * 60, 14 * 60)).toBe(true); // 13:59 EAT
    expect(isQuietTime(at(11, 0), 12 * 60, 14 * 60)).toBe(false); // 14:00 EAT (end exclusive)
  });

  it('treats missing or equal bounds as no quiet hours', () => {
    expect(isQuietTime(at(19), null, 7 * 60)).toBe(false);
    expect(isQuietTime(at(19), 22 * 60, undefined)).toBe(false);
    expect(isQuietTime(at(19), 22 * 60, 22 * 60)).toBe(false);
  });
});
