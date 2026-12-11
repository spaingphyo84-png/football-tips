import { prisma } from '../src/lib/prisma';
import { archiveOldMatches } from '../src/services/maintenance';
import {
  footballDayEnd,
  footballDayStart,
  isInFootballDay,
  nextFootballDayStart,
} from '../src/utils/bettingDay';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Myanmar Football Day (12:00 PM -> 11:59 AM MMT)', () => {
  it('keeps the same Football Day across midnight MMT', () => {
    const beforeMidnight = new Date('2026-12-10T14:30:00.000Z'); // 21:00 MMT Dec 10
    const midnight = new Date('2026-12-10T17:30:00.000Z'); // 00:00 MMT Dec 11
    const beforeNoon = new Date('2026-12-11T05:29:59.999Z'); // 11:59:59 MMT Dec 11
    const noon = new Date('2026-12-11T05:30:00.000Z'); // 12:00 MMT Dec 11

    // The night match still belongs to the Dec 10 Football Day at midnight.
    expect(footballDayStart(midnight).toISOString()).toBe('2026-12-10T05:30:00.000Z');
    expect(isInFootballDay(beforeMidnight, midnight)).toBe(true);
    expect(isInFootballDay(beforeMidnight, beforeNoon)).toBe(true);

    // Exactly at noon the next cycle begins and the night match is now old.
    expect(footballDayStart(noon).toISOString()).toBe('2026-12-11T05:30:00.000Z');
    expect(isInFootballDay(beforeMidnight, noon)).toBe(false);

    expect(footballDayEnd(beforeNoon).toISOString()).toBe('2026-12-11T05:29:59.999Z');
    expect(nextFootballDayStart(beforeNoon).toISOString()).toBe('2026-12-11T05:30:00.000Z');
    expect(nextFootballDayStart(noon).toISOString()).toBe('2026-12-12T05:30:00.000Z');
  });

  it('archives night matches only at noon, never at midnight', async () => {
    const stamp = Date.now();
    const league = `Football Day Test ${stamp}`;
    const oldMatch = await prisma.match.create({
      data: {
        league,
        homeTeam: `Old Home ${stamp}`,
        awayTeam: `Old Away ${stamp}`,
        kickoff: new Date('2020-06-10T04:00:00.000Z'), // 10:30 MMT before noon cutoff
      },
    });
    const nightMatch = await prisma.match.create({
      data: {
        league,
        homeTeam: `Night Home ${stamp}`,
        awayTeam: `Night Away ${stamp}`,
        kickoff: new Date('2020-06-10T14:30:00.000Z'), // 21:00 MMT same Football Day
      },
    });

    try {
      // 00:00 MMT on June 11: only the pre-noon match from the previous day is old.
      await archiveOldMatches(new Date('2020-06-10T17:30:00.000Z'));
      let old = await prisma.match.findUniqueOrThrow({ where: { id: oldMatch.id } });
      let night = await prisma.match.findUniqueOrThrow({ where: { id: nightMatch.id } });
      expect(old.archivedAt).not.toBeNull();
      expect(night.archivedAt).toBeNull();

      // 12:00 MMT on June 11: the night match moves to the Track Record source.
      await archiveOldMatches(new Date('2020-06-11T05:30:00.000Z'));
      night = await prisma.match.findUniqueOrThrow({ where: { id: nightMatch.id } });
      expect(night.archivedAt).not.toBeNull();
    } finally {
      await prisma.match.deleteMany({ where: { id: { in: [oldMatch.id, nightMatch.id] } } });
    }
  });

  it('uses a 24-hour noon-to-noon window', () => {
    const start = footballDayStart(new Date('2026-12-11T08:00:00.000Z'));
    const end = footballDayEnd(new Date('2026-12-11T08:00:00.000Z'));
    expect(end.getTime() - start.getTime()).toBe(DAY_MS - 1);
  });
});
