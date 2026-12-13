// Keep Node-only runner types out of the mobile TypeScript configuration.
const assert = require('node:assert/strict') as {
  deepEqual(actual: unknown, expected: unknown): void;
  equal(actual: unknown, expected: unknown): void;
  ok(value: unknown): void;
};
const { test } = require('node:test') as { test(name: string, run: () => void): void };
import { dashboardTransitionTimes, selectDayExams, selectWeekExams, startDashboardClock } from '../../src/screens/scheduleDashboard';
import { getExamsForDate, projectExamsForWeek, buildExamWeeksSummary } from '../../src/services/examScheduleMapper';
import { computeTermWeek, getTodayDayOfWeek } from '../../src/services/scheduleParser';
import type { ExamItem } from '../../src/types/models';

function exam(id: string, dateText: string, start = '09:00'): ExamItem {
  return { id, courseName: id, courseCode: '', examType: '期末', dateText,
    startTimeText: start, endTimeText: '11:00',
    startIso: dateText ? dateText + 'T' + start + ':00' : null,
    endIso: dateText ? dateText + 'T11:00:00' : null,
    rawTimeText: '', location: '', seatNumber: '', campus: '', invigilator: '' };
}

test('week and day views reuse the original projection and preserve ordering and undated behavior', () => {
  const term = '2026-12-07';
  const now = new Date(2026, 11, 14, 8);
  const exams = [exam('C', '2026-12-14', '10:00'), exam('B', '2026-12-14'),
    exam('A', '2026-12-14'), exam('previous', '2026-12-13'), exam('TBD', '')];
  const summary = buildExamWeeksSummary(exams, term, [], now);
  for (const week of [1, 2, 3]) {
    const actual = selectWeekExams(summary.projected, week);
    assert.deepEqual(actual, projectExamsForWeek(exams, week, term, [], now));
    assert.ok(actual.every(e => summary.projected.includes(e)));
  }
  const today = selectDayExams(summary.projected, '2026-12-14');
  assert.deepEqual(today, getExamsForDate(exams, now, term, [], now));
  assert.deepEqual(today.map(e => e.exam.id), ['A', 'B', 'C']);
  assert.deepEqual(selectDayExams(summary.projected, '2026-12-15'), []);
});

test('foreground clock rolls Sunday into Monday, pauses when hidden and catches up on resume', () => {
  let now = new Date(2026, 11, 13, 23, 59, 59, 999);
  let timer: { run: () => void; delay: number } | null = null;
  const dates: Date[] = [];
  const foreground = startDashboardClock(date => dates.push(date), { now: () => now, schedule: (run, delay) => {
    timer = { run, delay };
    return () => { timer = null; };
  }});
  const next = () => {
    if (!timer) throw new Error('Missing foreground timer');
    return timer;
  };
  foreground(true);
  assert.equal(next().delay, 1);
  assert.equal(getTodayDayOfWeek(dates[0]), 7);
  now = new Date(2026, 11, 14, 0, 0, 0, 0);
  next().run();
  assert.equal(getTodayDayOfWeek(dates[1]), 1);
  assert.equal(computeTermWeek('2026-12-07', dates[1]), 2);
  foreground(true);
  assert.equal(dates.length, 2);
  foreground(false);
  assert.equal(timer, null);
  now = new Date(2026, 11, 22, 9);
  foreground(true);
  assert.equal(computeTermWeek('2026-12-07', dates[2]), 3);
  foreground(false);
  assert.equal(timer, null);
});

test('next refresh follows local calendar midnight across a clock change', () => {
  for (const current of [new Date(2026, 2, 8, 0, 15), new Date(2026, 10, 1, 0, 15)]) {
    let delay = 0;
    const foreground = startDashboardClock(() => {}, { now: () => current, schedule: (_, ms) => { delay = ms; return () => {}; } });
    foreground(true);
    const next = new Date(current.getTime() + delay);
    assert.equal(next.getDate(), current.getDate() + 1);
    assert.equal(next.getHours(), 0); assert.equal(next.getMinutes(), 0);
    foreground(false);
  }
});

test('a foreground dashboard wakes at exam expiry and only relevant class boundaries', () => {
  const now = new Date(2026, 11, 14, 8, 59);
  const makeExam = exam('A', '2026-12-14', '09:00');
  const next = dashboardTransitionTimes([makeExam], [{section: 1, start: '09:00', end: '09:45'}]);
  assert.equal(next(now), +new Date(2026, 11, 14, 9));
  assert.equal(next(new Date(2026, 11, 14, 9)), +new Date(2026, 11, 14, 9, 46));
  assert.equal(next(new Date(2026, 11, 14, 9, 46)), +new Date(2026, 11, 14, 11) + 1);
  assert.equal(next(new Date(2026, 11, 14, 12)), Infinity);
  assert.equal(dashboardTransitionTimes([{...makeExam, endIso: null}], [])(now), +new Date(2026, 11, 14, 11) + 1);
});
