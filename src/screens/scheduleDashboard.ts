import { parseExamIsoLocal } from '../services/examParser';
import type { ExamItem, PeriodTime } from '../types/models';
import type { ProjectedTimetableExam } from '../services/examScheduleMapper';

// The summary has already parsed and projected every exam, in local date/time/ID order.
export function selectWeekExams(projected: ProjectedTimetableExam[], week: number) {
  return projected.filter((entry) => entry.week === week).sort(
    (a, b) => a.dayOfWeek - b.dayOfWeek || a.startMin - b.startMin ||
      a.startSection - b.startSection || a.exam.id.localeCompare(b.exam.id)
  );
}

export function selectDayExams(projected: ProjectedTimetableExam[], date: string) {
  return projected.filter((entry) => entry.dateStr === date);
}

// getExamCountdown changes to "past" strictly after the end; an exam without an end
// uses a 2h fallback. Couple live text treats the final class minute as inclusive.
export function dashboardTransitionTimes(exams: ExamItem[], periods: PeriodTime[]) {
  const examEnds = exams.filter(e => e.startIso).map(e => e.endIso
    ? parseExamIsoLocal(e.endIso).getTime() + 1
    : parseExamIsoLocal(e.startIso!).getTime() + 2 * 3_600_000 + 1);
  const minutes: number[] = [];
  for (const period of periods) {
    for (const [text, extra] of [[period.start, 0], [period.end, 1]] as const) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(text);
      if (m && +m[1] < 24 && +m[2] < 60) minutes.push(+m[1] * 60 + +m[2] + extra);
    }
  }
  return (time: Date) => {
    const stamp = time.getTime();
    let next = Infinity;
    for (const end of examEnds) if (end > stamp && end < next) next = end;
    for (const minute of minutes) {
      const boundary = new Date(stamp);
      boundary.setHours(0, minute, 0, 0);
      if (+boundary > stamp && +boundary < next) next = +boundary;
    }
    return next;
  };
}

// A single foreground timer, not polling. setHours handles local midnight across DST.
interface DashboardClockOptions {
  now?: () => Date;
  schedule?: (callback: () => void, delayMs: number) => () => void;
  nextTransition?: (now: Date) => number;
}

export function startDashboardClock(onChange: (now: Date) => void, options: DashboardClockOptions = {}) {
  const {
    now = () => new Date(),
    nextTransition = () => Infinity,
    schedule = (callback, ms) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    },
  } = options;
  let cancel: (() => void) | undefined;
  let active = false;
  const refresh = () => {
    if (!active) return;
    const time = now();
    onChange(time);
    const next = new Date(time.getTime());
    next.setHours(24, 0, 0, 0);
    cancel = schedule(refresh, Math.max(1, Math.min(+next, nextTransition(time)) - +time));
  };
  return (foreground: boolean) => {
    if (foreground === active) return;
    active = foreground;
    cancel?.();
    cancel = undefined;
    if (foreground) refresh();
  };
}
