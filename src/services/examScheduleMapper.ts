import { CAMPUS_PRESETS } from '../constants/gdouTimetable';
import { CourseItem, ExamItem, PeriodTime } from '../types/models';
import { formatIsoLocalDate } from './academicCalendar';
import { ExamCountdown, getExamCountdown, parseExamIsoLocal } from './examParser';
import { computeRawTermWeek, parseLocalDateStrict } from './scheduleParser';
import { TimetableSlotCluster } from './timetableCluster';

export interface ProjectedTimetableExam {
  exam: ExamItem;
  dateStr: string; // YYYY-MM-DD
  week: number; // raw academic week (may be <= 0 or > totalWeeks)
  dayOfWeek: number; // 1 = Mon .. 7 = Sun
  startSection: number; // 1 .. N
  endSection: number; // 1 .. N
  startText: string; // HH:mm
  endText: string; // HH:mm
  startMin: number; // minutes since midnight
  endMin: number; // minutes since midnight
  countdown: ExamCountdown;
}

export interface TimetableExamSlot {
  id: string;
  dayOfWeek: number;
  startSection: number;
  endSection: number;
  exams: ProjectedTimetableExam[];
  primaryExam: ProjectedTimetableExam;
  hasExamConflict: boolean;
  overlappedCourses: CourseItem[];
  overlappedCurrentCourseCount: number;
  overlappedNonCurrentCourseCount: number;
}

export interface ExamWeeksSummary {
  projected: ProjectedTimetableExam[];
  examCountByWeek: Record<number, number>;
  nearestUpcoming: ProjectedTimetableExam | null;
  unscheduledCount: number;
}

function parseHhmmToMinutes(raw?: string): number | null {
  const m = String(raw ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

function minutesToHhmm(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function resolveExamDate(exam: ExamItem): Date | null {
  const strict = parseLocalDateStrict(exam.dateText);
  if (strict) return strict;
  if (exam.startIso) {
    const dt = parseExamIsoLocal(exam.startIso);
    if (Number.isFinite(dt.getTime())) {
      return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, 0, 0, 0);
    }
  }
  return null;
}

export function resolveExamTimeMinutes(exam: ExamItem): {
  startMin: number;
  endMin: number;
  startText: string;
  endText: string;
} | null {
  let startMin = parseHhmmToMinutes(exam.startTimeText);
  let endMin = parseHhmmToMinutes(exam.endTimeText);

  if (startMin === null && exam.startIso) {
    const dt = parseExamIsoLocal(exam.startIso);
    if (Number.isFinite(dt.getTime())) {
      startMin = dt.getHours() * 60 + dt.getMinutes();
    }
  }
  if (endMin === null && exam.endIso) {
    const dt = parseExamIsoLocal(exam.endIso);
    if (Number.isFinite(dt.getTime())) {
      endMin = dt.getHours() * 60 + dt.getMinutes();
    }
  }

  if (startMin === null) return null;
  if (endMin === null || endMin <= startMin) {
    endMin = Math.min(23 * 60 + 59, startMin + 120);
  }

  return {
    startMin,
    endMin,
    startText: minutesToHhmm(startMin),
    endText: minutesToHhmm(endMin),
  };
}

/**
 * Map a wall-clock exam time interval `[startMin, endMin]` to timetable section indices.
 * Prefers periods overlapping by >= 10 minutes (avoiding 5-minute tail spillover across presets),
 * falling back to any positive overlap, then to the nearest period for off-hour / lunch exams.
 */
export function mapTimeRangeToSections(
  startMin: number,
  endMin: number,
  periods: PeriodTime[]
): { startSection: number; endSection: number } {
  const effectivePeriods =
    periods.length > 0 ? periods : CAMPUS_PRESETS.huguang_0810.periods;

  const parsed = effectivePeriods
    .map((p) => {
      const pStart = parseHhmmToMinutes(p.start);
      const pEnd = parseHhmmToMinutes(p.end);
      if (pStart === null || pEnd === null) return null;
      return { section: p.section, pStart, pEnd };
    })
    .filter((p): p is { section: number; pStart: number; pEnd: number } => Boolean(p))
    .sort((a, b) => a.section - b.section);

  if (parsed.length === 0) {
    return { startSection: 1, endSection: 2 };
  }

  const strongMatches: number[] = [];
  const anyMatches: number[] = [];

  for (const p of parsed) {
    const overlap = Math.min(endMin, p.pEnd) - Math.max(startMin, p.pStart);
    if (overlap >= 10) {
      strongMatches.push(p.section);
    }
    if (overlap > 0) {
      anyMatches.push(p.section);
    }
  }

  if (strongMatches.length > 0) {
    return {
      startSection: strongMatches[0],
      endSection: strongMatches[strongMatches.length - 1],
    };
  }
  if (anyMatches.length > 0) {
    return {
      startSection: anyMatches[0],
      endSection: anyMatches[anyMatches.length - 1],
    };
  }

  // Fallback for lunch-break or off-hour exams: anchor to nearest period start/midpoint
  let nearestIdx = 0;
  let bestDist = Number.MAX_SAFE_INTEGER;
  for (let i = 0; i < parsed.length; i++) {
    const mid = (parsed[i].pStart + parsed[i].pEnd) / 2;
    const dist = Math.abs(mid - startMin);
    if (dist < bestDist) {
      bestDist = dist;
      nearestIdx = i;
    }
  }
  const durationMins = Math.max(45, endMin - startMin);
  const desiredSpan = Math.max(1, Math.min(2, Math.round(durationMins / 50)));
  const startSection = parsed[nearestIdx].section;
  const endIdx = Math.min(parsed.length - 1, nearestIdx + desiredSpan - 1);
  const endSection = parsed[endIdx].section;
  return { startSection, endSection };
}

export function getShortExamBadgeLabel(examType: string): string {
  const s = String(examType ?? '').trim();
  if (!s) return '考试';
  if (s.includes('期末')) return '期末考';
  if (s.includes('期中')) return '期中考';
  if (s.includes('补考')) return '补考';
  if (s.includes('缓考')) return '缓考';
  if (s.includes('重修')) return '重修考';
  if (s.includes('测验') || s.includes('小测')) return '测验';
  if (s.includes('机考') || s.includes('上机')) return '机考';
  if (s.includes('答辩')) return '答辩';
  return s.length <= 4 ? s : '考试';
}

export function projectExamToTimetable(
  exam: ExamItem,
  termStartDate: string,
  periods: PeriodTime[],
  now: Date = new Date()
): ProjectedTimetableExam | null {
  const date = resolveExamDate(exam);
  if (!date) return null;
  const timeInfo = resolveExamTimeMinutes(exam);
  if (!timeInfo) return null;

  const dateStr = formatIsoLocalDate(date);
  const week = computeRawTermWeek(termStartDate, date);
  const rawDow = date.getDay();
  const dayOfWeek = rawDow === 0 ? 7 : rawDow;
  const { startSection, endSection } = mapTimeRangeToSections(
    timeInfo.startMin,
    timeInfo.endMin,
    periods
  );

  return {
    exam,
    dateStr,
    week,
    dayOfWeek,
    startSection,
    endSection,
    startText: timeInfo.startText,
    endText: timeInfo.endText,
    startMin: timeInfo.startMin,
    endMin: timeInfo.endMin,
    countdown: getExamCountdown(exam, now),
  };
}

export function projectExamsForWeek(
  exams: ExamItem[],
  selectedWeek: number,
  termStartDate: string,
  periods: PeriodTime[],
  now: Date = new Date()
): ProjectedTimetableExam[] {
  const list: ProjectedTimetableExam[] = [];
  for (const exam of exams) {
    const projected = projectExamToTimetable(exam, termStartDate, periods, now);
    if (projected && projected.week === selectedWeek) {
      list.push(projected);
    }
  }
  list.sort(
    (a, b) =>
      a.dayOfWeek - b.dayOfWeek ||
      a.startMin - b.startMin ||
      a.startSection - b.startSection ||
      a.exam.id.localeCompare(b.exam.id)
  );
  return list;
}

export function getExamsForDate(
  exams: ExamItem[],
  date: Date,
  termStartDate: string,
  periods: PeriodTime[],
  now: Date = new Date()
): ProjectedTimetableExam[] {
  const targetDateStr = formatIsoLocalDate(date);
  const list: ProjectedTimetableExam[] = [];
  for (const exam of exams) {
    const projected = projectExamToTimetable(exam, termStartDate, periods, now);
    if (projected && projected.dateStr === targetDateStr) {
      list.push(projected);
    }
  }
  list.sort(
    (a, b) => a.startMin - b.startMin || a.exam.id.localeCompare(b.exam.id)
  );
  return list;
}

export function buildExamWeeksSummary(
  exams: ExamItem[],
  termStartDate: string,
  periods: PeriodTime[],
  now: Date = new Date()
): ExamWeeksSummary {
  const projected: ProjectedTimetableExam[] = [];
  const examCountByWeek: Record<number, number> = {};
  let unscheduledCount = 0;

  for (const exam of exams) {
    const p = projectExamToTimetable(exam, termStartDate, periods, now);
    if (!p) {
      unscheduledCount += 1;
      continue;
    }
    projected.push(p);
    if (p.week >= 1) {
      examCountByWeek[p.week] = (examCountByWeek[p.week] ?? 0) + 1;
    }
  }

  projected.sort(
    (a, b) =>
      a.dateStr.localeCompare(b.dateStr) ||
      a.startMin - b.startMin ||
      a.exam.id.localeCompare(b.exam.id)
  );

  const nearestUpcoming =
    projected.find((p) => p.countdown.status === 'today' || p.countdown.status === 'upcoming') ??
    null;

  return {
    projected,
    examCountByWeek,
    nearestUpcoming,
    unscheduledCount,
  };
}

function hasExamTimeConflict(exams: ProjectedTimetableExam[]): boolean {
  for (let i = 0; i < exams.length; i++) {
    for (let j = i + 1; j < exams.length; j++) {
      if (exams[i].startMin < exams[j].endMin && exams[j].startMin < exams[i].endMin) {
        return true;
      }
    }
  }
  return false;
}

function sortSlotExams(a: ProjectedTimetableExam, b: ProjectedTimetableExam): number {
  const aPast = a.countdown.status === 'past' ? 1 : 0;
  const bPast = b.countdown.status === 'past' ? 1 : 0;
  if (aPast !== bPast) return aPast - bPast;
  if (a.startMin !== b.startMin) return a.startMin - b.startMin;
  if (a.startSection !== b.startSection) return a.startSection - b.startSection;
  return a.exam.id.localeCompare(b.exam.id);
}

/**
 * Merges projected exams for the displayed week with existing course `TimetableSlotCluster`s.
 * Guarantees:
 * 1. Exams NEVER visually hide or cover clickable course cards: overlapping current-week
 *    course clusters merge cleanly into the exam slot and remain accessible via `overlappedCourses`.
 * 2. Overlapping standalone non-current-week (ghost) clusters attach silently to `overlappedCourses`
 *    WITHOUT stretching the exam card's section bounds.
 * 3. Multiple exams in the same day/time group cleanly with accurate `hasExamConflict` detection.
 */
export function mergeExamsIntoTimetableSlots(
  clusters: TimetableSlotCluster[],
  weekExams: ProjectedTimetableExam[]
): {
  courseClusters: TimetableSlotCluster[];
  examSlots: TimetableExamSlot[];
} {
  if (weekExams.length === 0) {
    return { courseClusters: clusters, examSlots: [] };
  }

  const courseClusters: TimetableSlotCluster[] = [];
  const examSlots: TimetableExamSlot[] = [];

  for (let day = 1; day <= 7; day++) {
    const dayClusters = clusters.filter((c) => c.dayOfWeek === day);
    const dayExams = weekExams.filter((e) => e.dayOfWeek === day);

    if (dayExams.length === 0) {
      courseClusters.push(...dayClusters);
      continue;
    }

    const activeDayClusters = dayClusters.filter((c) => c.currentWeekCount > 0);
    const ghostDayClusters = dayClusters.filter((c) => c.currentWeekCount === 0);

    type ActiveUnit =
      | { kind: 'exam'; startSection: number; endSection: number; data: ProjectedTimetableExam }
      | { kind: 'cluster'; startSection: number; endSection: number; data: TimetableSlotCluster };

    const units: ActiveUnit[] = [
      ...dayExams.map((e) => ({
        kind: 'exam' as const,
        startSection: e.startSection,
        endSection: e.endSection,
        data: e,
      })),
      ...activeDayClusters.map((c) => ({
        kind: 'cluster' as const,
        startSection: c.startSection,
        endSection: c.endSection,
        data: c,
      })),
    ].sort(
      (a, b) =>
        a.startSection - b.startSection ||
        b.endSection - a.endSection ||
        (a.kind === 'exam' ? -1 : 1)
    );

    interface ConnectedGroup {
      startSection: number;
      endSection: number;
      units: ActiveUnit[];
    }

    const groups: ConnectedGroup[] = [];
    for (const u of units) {
      const last = groups[groups.length - 1];
      if (last && u.startSection <= last.endSection) {
        last.units.push(u);
        last.startSection = Math.min(last.startSection, u.startSection);
        last.endSection = Math.max(last.endSection, u.endSection);
      } else {
        groups.push({ startSection: u.startSection, endSection: u.endSection, units: [u] });
      }
    }

    const dayExamSlots: TimetableExamSlot[] = [];

    for (const g of groups) {
      const groupExams = g.units
        .filter((u): u is Extract<ActiveUnit, { kind: 'exam' }> => u.kind === 'exam')
        .map((u) => u.data);
      const groupClusters = g.units
        .filter((u): u is Extract<ActiveUnit, { kind: 'cluster' }> => u.kind === 'cluster')
        .map((u) => u.data);

      if (groupExams.length === 0) {
        courseClusters.push(...groupClusters);
        continue;
      }

      const sortedExams = [...groupExams].sort(sortSlotExams);
      const primaryExam = sortedExams[0];
      const seenCourseIds = new Set<string>();
      const overlappedCourses: CourseItem[] = [];
      let overlappedCurrentCourseCount = 0;
      let overlappedNonCurrentCourseCount = 0;

      for (const cl of groupClusters) {
        for (const item of cl.items) {
          if (seenCourseIds.has(item.course.id)) continue;
          seenCourseIds.add(item.course.id);
          overlappedCourses.push(item.course);
          if (item.isCurrentWeek) {
            overlappedCurrentCourseCount += 1;
          } else {
            overlappedNonCurrentCourseCount += 1;
          }
        }
      }

      dayExamSlots.push({
        id: `exam-slot-d${day}-s${g.startSection}-${g.endSection}-${primaryExam.exam.id}`,
        dayOfWeek: day,
        startSection: g.startSection,
        endSection: g.endSection,
        exams: sortedExams,
        primaryExam,
        hasExamConflict: hasExamTimeConflict(sortedExams),
        overlappedCourses,
        overlappedCurrentCourseCount,
        overlappedNonCurrentCourseCount,
      });
    }

    // Attach overlapping standalone non-current-week clusters silently to exam slots
    // without stretching the exam slot's height.
    for (const ghost of ghostDayClusters) {
      const hitExamSlots = dayExamSlots.filter(
        (slot) => ghost.startSection <= slot.endSection && ghost.endSection >= slot.startSection
      );
      if (hitExamSlots.length > 0) {
        for (const slot of hitExamSlots) {
          const existingIds = new Set(slot.overlappedCourses.map((c) => c.id));
          for (const item of ghost.items) {
            if (existingIds.has(item.course.id)) continue;
            existingIds.add(item.course.id);
            slot.overlappedCourses.push(item.course);
            slot.overlappedNonCurrentCourseCount += 1;
          }
        }
      } else {
        courseClusters.push(ghost);
      }
    }

    examSlots.push(...dayExamSlots);
  }

  return { courseClusters, examSlots };
}
