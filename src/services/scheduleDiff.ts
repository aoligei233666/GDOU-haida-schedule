import { DAY_FULL_LABELS } from '../constants/gdouTimetable';
import { CourseItem, ScheduleDiffEntry, ScheduleDiffReport } from '../types/models';
import { isCourseSchedulable } from './scheduleParser';

function formatSlot(c: CourseItem): string {
  const day = DAY_FULL_LABELS[c.dayOfWeek - 1] ?? `周${c.dayOfWeek}`;
  return `${day} 第${c.startSection}-${c.endSection}节`;
}

function formatWeeks(c: CourseItem): string {
  return c.weekText || (c.weeks.length > 0 ? `${c.weeks[0]}-${c.weeks[c.weeks.length - 1]}周` : '周次待定');
}

function courseKey(c: CourseItem): string {
  const base = (c.code || c.name).trim().toLowerCase();
  return JSON.stringify([base, c.name.trim().toLowerCase()]);
}

function fullSignature(c: CourseItem): string {
  return JSON.stringify([
    courseKey(c),
    c.dayOfWeek,
    c.startSection,
    c.endSection,
    c.weeks.join(','),
    c.location.trim(),
    c.teacher.trim(),
  ]);
}

/**
 * Compare previously synced official courses against freshly synced official courses
 * to detect classroom changes, time/day rescheduling, week adjustments, teacher changes,
 * added courses, and removed/cancelled courses.
 * Manual and audit (`旁听`) courses are intentionally excluded from diffing.
 */
export function computeScheduleDiff(
  prevAllCourses: CourseItem[],
  nextAllCourses: CourseItem[],
  termLabel: string,
  comparedAtIso: string = new Date().toISOString()
): ScheduleDiffReport | null {
  const prevOfficial = prevAllCourses.filter(
    (c) => !c.isManual && !c.isAudit && isCourseSchedulable(c)
  );
  const nextOfficial = nextAllCourses.filter(
    (c) => !c.isManual && !c.isAudit && isCourseSchedulable(c)
  );

  // First-time sync (no prior official schedule) should not spam diff alerts
  if (prevOfficial.length === 0) return null;

  // Match exact duplicates by occurrence, not just existence. Reverse old rows and
  // consume new rows from the front to retain the original tie/report ordering.
  const exact = new Map<string, { indices: number[]; cursor: number }>();
  nextOfficial.forEach((course, i) => {
    const sig = fullSignature(course);
    const bucket = exact.get(sig);
    if (bucket) bucket.indices.push(i);
    else exact.set(sig, { indices: [i], cursor: 0 });
  });
  const usedNext = new Uint8Array(nextOfficial.length);
  const prevUnmatched: CourseItem[] = [];
  for (let i = prevOfficial.length - 1; i >= 0; i--) {
    const old = prevOfficial[i];
    const bucket = exact.get(fullSignature(old));
    if (bucket && bucket.cursor < bucket.indices.length) {
      usedNext[bucket.indices[bucket.cursor++]] = 1;
    } else {
      prevUnmatched.push(old);
    }
  }
  if (prevUnmatched.length === 0 && prevOfficial.length === nextOfficial.length) return null;

  const byCourse = new Map<string, number[]>();
  nextOfficial.forEach((course, i) => {
    if (usedNext[i]) return;
    const key = courseKey(course);
    const candidates = byCourse.get(key);
    if (candidates) candidates.push(i);
    else byCourse.set(key, [i]);
  });
  const entries: ScheduleDiffEntry[] = [];
  const removed: CourseItem[] = [];
  let seq = 0;

  // Only score unmatched slots of the same course. First new row wins a tie.
  for (const oldC of prevUnmatched) {
    const candidates = byCourse.get(courseKey(oldC));
    if (!candidates?.length) {
      removed.push(oldC);
      continue;
    }
    let best = 0;
    let bestScore = -1;
    const oldRoom = oldC.location.trim();
    const oldWeeks = oldC.weeks.join(',');
    for (let j = 0; j < candidates.length; j++) {
      const newC = nextOfficial[candidates[j]];
      let score = 1;
      if (oldC.dayOfWeek === newC.dayOfWeek) score += 3;
      if (oldC.startSection === newC.startSection && oldC.endSection === newC.endSection) score += 3;
      if (oldRoom === newC.location.trim()) score += 2;
      if (oldWeeks === newC.weeks.join(',')) score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = j;
      }
    }

    const [index] = candidates.splice(best, 1);
    usedNext[index] = 1;
    const newC = nextOfficial[index];
    const slotChanged =
      oldC.dayOfWeek !== newC.dayOfWeek ||
      oldC.startSection !== newC.startSection ||
      oldC.endSection !== newC.endSection;
    const roomChanged = oldC.location.trim() !== newC.location.trim();
    const weeksChanged = oldC.weeks.join(',') !== newC.weeks.join(',');
    const teacherChanged = oldC.teacher.trim() !== newC.teacher.trim();

    if (roomChanged) {
      entries.push({
        id: `diff-room-${seq++}`,
        kind: 'room_changed',
        courseName: newC.name,
        courseCode: newC.code,
        summary: `换教室（${formatSlot(newC)}）：${oldC.location} → ${newC.location}`,
        beforeText: oldC.location,
        afterText: newC.location,
      });
    }
    if (slotChanged) {
      entries.push({
        id: `diff-time-${seq++}`,
        kind: 'time_changed',
        courseName: newC.name,
        courseCode: newC.code,
        summary: `调课时间：${formatSlot(oldC)} → ${formatSlot(newC)}`,
        beforeText: formatSlot(oldC),
        afterText: formatSlot(newC),
      });
    }
    if (weeksChanged) {
      entries.push({
        id: `diff-weeks-${seq++}`,
        kind: 'weeks_changed',
        courseName: newC.name,
        courseCode: newC.code,
        summary: `周次变动（${formatSlot(newC)}）：${formatWeeks(oldC)} → ${formatWeeks(newC)}`,
        beforeText: formatWeeks(oldC),
        afterText: formatWeeks(newC),
      });
    }
    if (teacherChanged) {
      entries.push({
        id: `diff-teacher-${seq++}`,
        kind: 'teacher_changed',
        courseName: newC.name,
        courseCode: newC.code,
        summary: `任课教师变更：${oldC.teacher} → ${newC.teacher}`,
        beforeText: oldC.teacher,
        afterText: newC.teacher,
      });
    }
  }

  // 3) Unpaired old courses => removed / suspended
  for (const oldC of removed.reverse()) {
    entries.push({
      id: `diff-rem-${seq++}`,
      kind: 'removed',
      courseName: oldC.name,
      courseCode: oldC.code,
      summary: `停课 / 移除：${formatSlot(oldC)} @${oldC.location} (${formatWeeks(oldC)})`,
      beforeText: `${formatSlot(oldC)} @${oldC.location}`,
    });
  }

  // 4) Unpaired new courses => newly scheduled
  for (let i = 0; i < nextOfficial.length; i++) {
    if (usedNext[i]) continue;
    const newC = nextOfficial[i];
    entries.push({
      id: `diff-add-${seq++}`,
      kind: 'added',
      courseName: newC.name,
      courseCode: newC.code,
      summary: `新增排课：${formatSlot(newC)} @${newC.location} (${formatWeeks(newC)})`,
      afterText: `${formatSlot(newC)} @${newC.location}`,
    });
  }

  if (entries.length === 0) return null;

  return {
    comparedAtIso,
    termLabel,
    entries,
    dismissed: false,
  };
}
