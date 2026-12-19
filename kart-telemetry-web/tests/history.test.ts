import { planSession, initialOptions } from '../src/telemetry/personalCoach';
import { expect, it } from 'vitest';
import { run, sample, circle } from './helpers';
import {
  backup,
  courseFor,
  decodeBackup,
  earlier,
  logId,
  matchTrack,
  rank,
  summarize,
  trainingDay,
  validDay,
} from '../src/history/model';
import { reopen } from '../src/history/useArchive';

const base = run();
const track = base.track;
const session = run({ track, externalRefFile: sample });
const meta = {
  id: 'first',
  trackId: 'abc',
  day: '2026-12-17',
  created: 123,
  note: 'dry',
  fileName: sample.fileName,
  parseOptions: sample.parseOptions,
};
const row = summarize(meta, session);

it('prefers the log date, checks leap days and supports dated file names', () => {
  const file = { name: 'kart-20260212.csv', lastModified: 0 };
  expect(trainingDay(file, sample.fileText)).toBe('2026-12-17');
  expect(trainingDay(file, '<time>2024-02-29T00:30:00Z</time>')).toBe('2024-02-29');
  expect(trainingDay(file, '')).toBe('2026-02-12');
  expect(validDay('2025-02-29')).toBe(false);
});
it('recognizes the same layout and rejects a remote circuit or reverse gate', () => {
  expect(matchTrack(sample, [{ ...track, originLat: track.originLat + 10 }, track])).toBe(track);
  expect(matchTrack({ ...sample, ...circle() }, [track])).toBeUndefined();
  const { dx, dy } = track.gate.direction;
  expect(
    matchTrack(sample, [{ ...track, gate: { ...track.gate, direction: { dx: -dx, dy: -dy } } }]),
  ).toBeUndefined();
});
it('keeps aliases and line endings out of identity, separates timing definitions', async () => {
  expect(await logId('a\rb\r\n')).toEqual(await logId('a\nb\n'));
  const { id } = await courseFor(track);
  expect((await courseFor({ ...track, name: 'alias' })).id).toBe(id);
  expect((await courseFor({ ...track, splits: [100] })).id).not.toBe(id);
});
it('ranks actual local flying laps only and records bend stats', () => {
  expect(row.laps).toHaveLength(5);
  expect(row.laps[0].n).toBe(3);
  expect(row.pb).toBeCloseTo(48.587, 3);
  expect(row.turns[0].median).toBeGreaterThanOrEqual(row.turns[0].best);
  const leaderboard = rank([row, { ...row, laps: [{ n: 1, time: 40 }] }]);
  expect(leaderboard[0].time).toBe(40);
  expect(leaderboard.some((v) => v.n === 0)).toBe(false);
});
it('only recalls earlier days on the identical layout with sufficient flying laps', () => {
  const prev = { ...row, id: 'before', day: '2026-12-10' };
  const others = [
    prev,
    row,
    { ...prev, id: 'first' },
    { ...prev, trackId: 'other' },
    { ...prev, laps: [] },
    { ...prev, day: row.day },
    { ...prev, day: '2027-01-01' },
  ];
  expect(earlier(others, row)).toEqual([prev]);
  expect(earlier(others)).toEqual([]);
});
it('blocks mismatched and self comparisons before reading storage', async () => {
  const data = { entries: [row], courses: [{ id: row.trackId, model: track }] };
  await expect(reopen(data, row, row)).rejects.toThrow(/不同记录/);
  await expect(reopen(data, row, { ...row, id: 'other', trackId: 'unknown' })).rejects.toThrow(
    /同一赛道/,
  );
});
it('round trips logs, ignores forged PBs and rejects modified data or incompatible versions', async () => {
  const course = await courseFor(track);
  const entry = { ...row, id: await logId(sample.fileText), trackId: course.id };
  const json = backup([entry], [course], [sample.fileText]);
  const raw = JSON.parse(json);
  raw.logs[0].pb = 1;
  const items = await decodeBackup(JSON.stringify(raw));
  expect(items[0].entry).toEqual(entry);
  for (const patch of [
    { version: 2 },
    { logs: [{ ...raw.logs[0], fileText: 'corrupt' }] },
    { courses: [{ ...course, id: 'wrong' }] },
    { logs: [raw.logs[0], raw.logs[0]] },
    { logs: [{ ...raw.logs[0], day: 'invalid' }] },
  ]) {
    await expect(decodeBackup(JSON.stringify({ ...raw, ...patch }))).rejects.toThrow();
  }
});

it('keeps the three archived indicators consistent with live coaching', () => {
  for (const goal of ['pace', 'steady', 'exit'] as const) {
    const plan = planSession(session, { ...initialOptions, goal });
    for (const card of plan.cards) {
      const archived = row.turns.find((t) => t.id === card.turn.id)!;
      expect(archived.signals[goal]).toEqual({ eligible: card.eligible, value: card.values.value });
    }
  }
});
