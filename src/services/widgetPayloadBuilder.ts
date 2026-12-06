import { DAY_FULL_LABELS, getActivePeriods } from '../constants/gdouTimetable';
import { AppSettings, CourseItem, ExamItem } from '../types/models';
import {
  buildTodayLiveSnapshot,
  getCoursesForDate,
  TodayClassLiveItem,
} from './academicCalendar';
import { parseExamIsoLocal } from './examParser';
import { getExamsForDate, getShortExamBadgeLabel } from './examScheduleMapper';
import { getCourseTimeSpan, parseLocalDateStrict } from './scheduleParser';
import { sanitizeForZeroRetention } from './zeroRetentionSanitizer';

export interface NativeWidgetCourseRow {
  name: string;
  location: string;
  time: string;
  sectionText: string;
  status: TodayClassLiveItem['status'];
  startMin: number;
  endMin: number;
}

export interface NativeWidgetDaySnapshot {
  dateStr: string;
  week: number;
  weekdayLabel: string;
  overrideBadge: string | null;
  isHoliday: boolean;
  holidayLabel: string;
  items: NativeWidgetCourseRow[];
}

export interface NativeWidgetPayload {
  updatedAtIso: string;
  termLabel: string;
  totalCourseCount: number;
  dateStr: string;
  week: number;
  weekdayLabel: string;
  overrideBadge: string | null;
  state: 'ongoing' | 'upcoming' | 'holiday' | 'done' | 'empty';
  headline: string;
  subline: string;
  activeCourseName: string;
  activeCourseRoom: string;
  activeCourseTime: string;
  minutesDelta: number;
  todayItems: NativeWidgetCourseRow[];
  upcomingDays: NativeWidgetDaySnapshot[];
  nextClassDayLabel: string;
  nextClassDayItems: NativeWidgetCourseRow[];
  nextExamTitle: string;
  nextExamCountdown: string;
}

function hhmmToMinutesSafe(hhmm: string): number {
  const [hRaw, mRaw] = String(hhmm || '').split(':');
  const h = parseInt(hRaw || '0', 10);
  const m = parseInt(mRaw || '0', 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function buildDayScheduleRows(
  dayCourses: CourseItem[],
  exams: ExamItem[],
  targetDate: Date,
  settings: AppSettings,
  nowMinutes: number | null,
  now: Date
): NativeWidgetCourseRow[] {
  const periods = getActivePeriods(settings);
  const courseRows: NativeWidgetCourseRow[] = dayCourses.map((c) => {
    const { startText, endText } = getCourseTimeSpan(c, periods);
    const startMin = hhmmToMinutesSafe(startText);
    const endMin = hhmmToMinutesSafe(endText);
    const status: TodayClassLiveItem['status'] =
      nowMinutes === null
        ? 'upcoming'
        : nowMinutes >= endMin
          ? 'finished'
          : nowMinutes >= startMin
            ? 'ongoing'
            : 'upcoming';
    return {
      name: String(c.name || '').trim() || '未命名课程',
      location: String(c.customLocation?.trim() || c.location || '').trim() || '待定教室',
      time: `${startText}-${endText}`,
      sectionText: `${c.startSection}-${c.endSection}节`,
      status,
      startMin,
      endMin,
    };
  });

  const examRows: NativeWidgetCourseRow[] =
    settings.showExamsInSchedule !== false
      ? getExamsForDate(exams, targetDate, settings.termStartDate, periods, now).map((pe) => {
          const status: TodayClassLiveItem['status'] =
            nowMinutes === null
              ? 'upcoming'
              : nowMinutes >= pe.endMin
                ? 'finished'
                : nowMinutes >= pe.startMin
                  ? 'ongoing'
                  : 'upcoming';
          const loc = [pe.exam.location, pe.exam.seatNumber ? `座${pe.exam.seatNumber}` : '']
            .filter(Boolean)
            .join(' · ');
          return {
            name: `[考试] ${String(pe.exam.courseName || '').trim() || '未命名考试'}`,
            location: loc || '考场待公布',
            time: `${pe.startText}-${pe.endText}`,
            sectionText: getShortExamBadgeLabel(pe.exam.examType),
            status,
            startMin: pe.startMin,
            endMin: pe.endMin,
          };
        })
      : [];

  return [...examRows, ...courseRows]
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin)
    .slice(0, 6);
}

function formatFutureDayLabel(
  offsetDays: number,
  date: Date,
  weekdayLabel: string,
  overrideBadge: string | null
): string {
  const base =
    offsetDays === 1
      ? `明天 ${weekdayLabel}`
      : offsetDays === 2
        ? `后天 ${weekdayLabel}`
        : `${date.getMonth() + 1}月${date.getDate()}日 ${weekdayLabel}`;
  return overrideBadge ? `${base}(${overrideBadge})` : base;
}

function resolveWidgetExamMeta(
  exam: ExamItem
): { exam: ExamItem; examDate: Date; sortTs: number; endTs: number } | null {
  const startDt = exam.startIso ? parseExamIsoLocal(exam.startIso) : null;
  const validStart = startDt && Number.isFinite(startDt.getTime()) ? startDt : null;
  const endDt = exam.endIso ? parseExamIsoLocal(exam.endIso) : null;
  const validEnd = endDt && Number.isFinite(endDt.getTime()) ? endDt : null;
  const strictDate = parseLocalDateStrict(exam.dateText);

  const examDate =
    strictDate ??
    (validStart
      ? new Date(validStart.getFullYear(), validStart.getMonth(), validStart.getDate())
      : validEnd
        ? new Date(validEnd.getFullYear(), validEnd.getMonth(), validEnd.getDate())
        : null);
  if (!examDate) return null;

  const endTs = validEnd
    ? validEnd.getTime()
    : validStart
      ? validStart.getTime() + 2 * 3600 * 1000
      : new Date(
          examDate.getFullYear(),
          examDate.getMonth(),
          examDate.getDate(),
          23,
          59,
          59,
          999
        ).getTime();
  const sortTs = validStart ? validStart.getTime() : examDate.getTime();
  return { exam, examDate, sortTs, endTs };
}

export function buildNativeWidgetPayload(
  courses: CourseItem[],
  exams: ExamItem[],
  settings: AppSettings,
  termLabel: string,
  now: Date = new Date()
): NativeWidgetPayload {
  const snap = buildTodayLiveSnapshot(courses, settings, now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const nowMs = now.getTime();
  const upcomingExam = exams
    .map((e) => resolveWidgetExamMeta(e))
    .filter(
      (x): x is { exam: ExamItem; examDate: Date; sortTs: number; endTs: number } =>
        Boolean(x && Number.isFinite(x.endTs) && x.endTs >= nowMs)
    )
    .sort((a, b) => a.sortTs - b.sortTs)[0];

  const nextExamTitle = upcomingExam ? String(upcomingExam.exam.courseName || '').trim() : '';
  const nextExamCountdown = upcomingExam
    ? (() => {
        const d = Math.max(
          0,
          Math.floor(
            (Date.UTC(
              upcomingExam.examDate.getFullYear(),
              upcomingExam.examDate.getMonth(),
              upcomingExam.examDate.getDate()
            ) -
              Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) /
              86_400_000
          )
        );
        return d === 0 ? '今天考试' : `还有 ${d} 天`;
      })()
    : '';

  // Build rolling 7-day snapshots so iOS WidgetKit & Android AppWidget can roll over
  // past midnight and recalculate live ongoing/upcoming classes even before the app is reopened.
  const upcomingDays: NativeWidgetDaySnapshot[] = [];
  let nextClassDayLabel = '';
  let nextClassDayItems: NativeWidgetCourseRow[] = [];

  for (let offset = 0; offset < 14; offset += 1) {
    const targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const { resolved, courses: dayCourses } = getCoursesForDate(courses, targetDate, settings);
    const weekdayLabel =
      DAY_FULL_LABELS[resolved.naturalDayOfWeek - 1] ?? `周${resolved.naturalDayOfWeek}`;
    const rows = buildDayScheduleRows(
      dayCourses,
      exams,
      targetDate,
      settings,
      offset === 0 ? nowMinutes : null,
      now
    );
    if (offset < 7) {
      upcomingDays.push({
        dateStr: resolved.dateStr,
        week: Math.max(1, resolved.effectiveWeek),
        weekdayLabel,
        overrideBadge: resolved.badgeText,
        isHoliday: resolved.isHoliday,
        holidayLabel: resolved.override?.label || '',
        items: rows,
      });
    }
    if (offset >= 1 && nextClassDayItems.length === 0 && rows.length > 0) {
      nextClassDayLabel = formatFutureDayLabel(
        offset,
        targetDate,
        weekdayLabel,
        resolved.badgeText
      );
      nextClassDayItems = rows;
    }
  }

  const todayRows =
    upcomingDays[0]?.items ??
    snap.items.slice(0, 6).map((it) => ({
      name: String(it.name || '').trim() || '未命名课程',
      location: String(it.location || '').trim() || '待定教室',
      time: `${it.startTime}-${it.endTime}`,
      sectionText: `${it.startSection}-${it.endSection}节`,
      status: it.status,
      startMin: hhmmToMinutesSafe(it.startTime),
      endMin: hhmmToMinutesSafe(it.endTime),
    }));

  const hasAnyCourses =
    courses.length > 0 || (settings.showExamsInSchedule !== false && exams.length > 0);
  let state: NativeWidgetPayload['state'] = snap.state;
  let headline = snap.headline;
  let subline = snap.subline;
  let activeCourseName = String(snap.activeCourse?.name || headline);
  let activeCourseTime = snap.activeCourse
    ? `${snap.activeCourse.startTime}-${snap.activeCourse.endTime}`
    : '';
  let minutesDelta = snap.minutesDelta ?? 0;

  const activeMatchedCourse = snap.activeCourse
    ? courses.find((c) => c.id === snap.activeCourse?.id)
    : undefined;
  let activeCourseRoom = String(
    activeMatchedCourse?.customLocation?.trim() ||
      snap.activeCourse?.location ||
      activeMatchedCourse?.location ||
      ''
  ).trim();

  // Promote today's ongoing/upcoming exam into live widget/Dynamic Island spotlight when applicable
  const todayExamRows = todayRows.filter((r) => r.name.startsWith('[考试] '));
  const ongoingExamRow = todayExamRows.find((r) => r.status === 'ongoing');
  const upcomingExamRow = todayExamRows.find((r) => r.status === 'upcoming');
  if (ongoingExamRow) {
    const minsLeft = Math.max(1, ongoingExamRow.endMin - nowMinutes);
    state = 'ongoing';
    headline = `考试中 · ${ongoingExamRow.name.replace(/^\[考试\]\s*/, '')}`;
    subline = `${ongoingExamRow.location} · ${ongoingExamRow.time} · 距交卷 ${minsLeft} 分钟`;
    activeCourseName = ongoingExamRow.name;
    activeCourseRoom = ongoingExamRow.location;
    activeCourseTime = ongoingExamRow.time;
    minutesDelta = minsLeft;
  } else if (
    upcomingExamRow &&
    (state !== 'ongoing' && (state !== 'upcoming' || upcomingExamRow.startMin < (snap.activeCourse ? hhmmToMinutesSafe(snap.activeCourse.startTime) : Number.MAX_SAFE_INTEGER)))
  ) {
    const minsUntil = Math.max(1, upcomingExamRow.startMin - nowMinutes);
    const timeDesc =
      minsUntil >= 60
        ? `${Math.floor(minsUntil / 60)}小时${minsUntil % 60 > 0 ? `${minsUntil % 60}分` : ''}`
        : `${minsUntil}分钟`;
    state = 'upcoming';
    headline = `今日考试 ${upcomingExamRow.time.split('-')[0]} · ${upcomingExamRow.name.replace(/^\[考试\]\s*/, '')}`;
    subline = `${upcomingExamRow.location} · 还有 ${timeDesc}`;
    activeCourseName = upcomingExamRow.name;
    activeCourseRoom = upcomingExamRow.location;
    activeCourseTime = upcomingExamRow.time;
    minutesDelta = minsUntil;
  } else if (todayExamRows.length > 0 && state === 'empty') {
    state = 'done';
    headline = `今日 ${todayExamRows.length} 场考试已全部结束`;
    subline = `第 ${snap.week} 周 ${snap.weekdayLabel} · 考试辛苦啦`;
    activeCourseName = headline;
  }

  if (!hasAnyCourses) {
    headline = '尚未同步课表';
    subline = '点击打开海大课表，一步登录教务同步课程';
    activeCourseName = headline;
  } else if ((state === 'empty' || state === 'holiday') && nextClassDayItems.length > 0) {
    subline =
      state === 'holiday'
        ? `假期停课 · 下个日程日 ${nextClassDayLabel}（共 ${nextClassDayItems.length} 项）`
        : `下个上课日：${nextClassDayLabel}（共 ${nextClassDayItems.length} 节）`;
  } else if (state === 'done' && nextClassDayItems.length > 0) {
    const firstNext = nextClassDayItems[0];
    subline = `下个上课日 ${nextClassDayLabel} · ${firstNext.time} ${firstNext.name}`;
  }

  return sanitizeForZeroRetention({
    updatedAtIso: now.toISOString(),
    termLabel: String(termLabel || '海大课表'),
    totalCourseCount:
      courses.length + (settings.showExamsInSchedule !== false ? exams.length : 0),
    dateStr: snap.dateStr,
    week: snap.week,
    weekdayLabel: snap.weekdayLabel,
    overrideBadge: snap.overrideBadge,
    state,
    headline,
    subline,
    activeCourseName,
    activeCourseRoom,
    activeCourseTime,
    minutesDelta,
    todayItems: todayRows,
    upcomingDays,
    nextClassDayLabel,
    nextClassDayItems,
    nextExamTitle,
    nextExamCountdown,
  });
}
