import { DEFAULT_SCHEDULE_APPEARANCE } from '../constants/gdouTimetable';
import { CourseItem, ExamItem, PersistedAppData } from '../types/models';
import { parseLocalDateStrict } from './scheduleParser';
import {
  buildTermArchiveKey,
  createInitialAppData,
  normalizeCampusPreset,
  normalizeCustomPeriods,
  normalizeTermArchives,
  normalizeThemePreference,
  SCHEMA_VERSION,
} from './storageHelpers';
import { sanitizeForZeroRetention } from './zeroRetentionSanitizer';

function inRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function validCourses(items: CourseItem[]): boolean {
  return Array.isArray(items) && items.every((c) =>
    c && typeof c.id === 'string' && typeof c.name === 'string' &&
    [c.code, c.teacher, c.location, c.campus, c.weekText, c.credit, c.classGroup].every(
      (value) => typeof value === 'string'
    ) &&
    [c.customNote, c.customLocation, c.parseWarning].every(
      (value) => value == null || typeof value === 'string'
    ) &&
    Number.isSafeInteger(c.colorIndex) &&
    (c.customColorIndex == null || Number.isSafeInteger(c.customColorIndex)) &&
    inRange(c.dayOfWeek, 0, 7) && inRange(c.startSection, 0, 16) &&
    inRange(c.endSection, c.startSection, 16) &&
    Array.isArray(c.weeks) && c.weeks.every((w) => inRange(w, 1, 30)) &&
    (c.todos == null || (Array.isArray(c.todos) && c.todos.every((t) =>
      t && typeof t.id === 'string' && typeof t.title === 'string' &&
      typeof t.dueDate === 'string' && (t.dueTime == null || typeof t.dueTime === 'string') &&
      (t.notificationId == null || typeof t.notificationId === 'string')
    )))
  );
}

function validExams(items: ExamItem[]): boolean {
  return Array.isArray(items) && items.every((e) => e &&
    [e.id, e.courseName, e.courseCode, e.dateText, e.startTimeText, e.endTimeText, e.location,
      e.examType, e.rawTimeText, e.seatNumber, e.campus, e.invigilator]
      .every((value) => typeof value === 'string')
  );
}

function requireValid(ok: unknown, field: string): asserts ok {
  if (!ok) throw new Error(`数据格式异常（${field}），未覆盖本地记录`);
}

// Validate before callers can replace state. Never silently discard malformed records.
export function normalizePersistedData(raw: unknown): PersistedAppData {
  requireValid(raw && typeof raw === 'object' && !Array.isArray(raw), '本地数据');
  const parsed = sanitizeForZeroRetention(raw) as Partial<PersistedAppData>;
  requireValid([parsed.courses, parsed.exams, parsed.grades].some(Array.isArray), '课表、考试或成绩');
  requireValid(parsed.courses === undefined || validCourses(parsed.courses), '课程');
  requireValid(parsed.exams === undefined || validExams(parsed.exams), '考试');
  requireValid(parsed.grades === undefined || (Array.isArray(parsed.grades) && parsed.grades.every((g) =>
    g && [g.id, g.courseName, g.courseCode, g.termKey, g.scoreText, g.courseCategory]
      .every((value) => typeof value === 'string') &&
    Number.isFinite(g.credit) && Number.isFinite(g.gpa) &&
    (g.numericScore == null || Number.isFinite(g.numericScore)) &&
    (g.subScores == null || (Array.isArray(g.subScores) && g.subScores.every((s) =>
      s && typeof s.itemName === 'string' && typeof s.scoreText === 'string'
    )))
  )), '成绩');
  requireValid(parsed.alarms === undefined || (Array.isArray(parsed.alarms) && parsed.alarms.every((a) =>
    a && typeof a.id === 'string' && typeof a.title === 'string' && typeof a.triggerIso === 'string' &&
    (a.notificationId == null || typeof a.notificationId === 'string')
  )), '闹钟');
  if (parsed.termArchives != null) {
    requireValid(typeof parsed.termArchives === 'object' && !Array.isArray(parsed.termArchives), '学期归档');
    for (const term of Object.values(parsed.termArchives)) {
      requireValid(term && validCourses(term.courses) &&
        (term.exams === undefined || validExams(term.exams)), '归档课表');
    }
  }
  if (parsed.coupleSchedule != null) requireValid(validCourses(parsed.coupleSchedule.courses), '情侣课表');
  const search = parsed.campusSearchHistory;
  if (search != null) requireValid(search.query && validCourses(search.courses), '搜课记录');
  const rooms = parsed.emptyClassroomSnapshot;
  if (rooms != null) requireValid(Array.isArray(rooms.params?.sections) &&
    Array.isArray(rooms.rooms) && rooms.rooms.every((room) => room && typeof room.roomName === 'string'), '空教室');
  const audit = parsed.graduationAudit;
  if (audit != null) requireValid(Array.isArray(audit.modules) && audit.modules.every((m) =>
    m && typeof m.name === 'string' && Number.isFinite(m.earnedCredits)), '学业进度');
  const diff = parsed.lastScheduleDiff;
  if (diff != null) requireValid(Array.isArray(diff.entries) && diff.entries.every((e) =>
    e && typeof e.summary === 'string'), '课表变动');
  const receipt = parsed.lastSyncReceipt;
  if (receipt != null) {
    requireValid(Array.isArray(receipt.steps) && receipt.steps.every((s) => typeof s === 'string') &&
      (receipt.warnings == null || (Array.isArray(receipt.warnings) &&
        receipt.warnings.every((w) => typeof w === 'string'))), '同步回执');
    for (const key of ['credentialsPurged', 'sessionLoggedOut', 'storageCleaned', 'cookiesFlushed'] as const) {
      receipt[key] = receipt[key] === true;
    }
  }
  const settings = parsed.settings;
  if (settings != null) {
    requireValid(typeof settings === 'object' && !Array.isArray(settings), '设置');
    const appearance = settings.appearance;
    if (appearance != null) {
      requireValid(typeof appearance === 'object' && !Array.isArray(appearance) &&
        [appearance.backgroundDimOpacity, appearance.cardOpacity].every((value) =>
          value == null || (Number.isFinite(value) && value >= 0 && value <= 1)
        ), '课表外观');
    }
    requireValid(settings.totalWeeks == null || inRange(settings.totalWeeks, 1, 30), '学期周数');
    requireValid(settings.termStartDate == null || (typeof settings.termStartDate === 'string' &&
      parseLocalDateStrict(settings.termStartDate)), '学期开始日期');
    requireValid(settings.calendarOverrides == null || (Array.isArray(settings.calendarOverrides) &&
      settings.calendarOverrides.every((o) => o && typeof o.date === 'string' &&
        typeof o.label === 'string' && parseLocalDateStrict(o.date))), '校历');
  }
  const defaults = createInitialAppData();
  const rawCouple = parsed.coupleSchedule;
  const coupleSchedule =
    rawCouple &&
    typeof rawCouple === 'object' &&
    Array.isArray(rawCouple.courses)
      ? {
          partnerName: String(rawCouple.partnerName || 'TA').trim().slice(0, 20) || 'TA',
          termLabel: String(rawCouple.termLabel || defaults.termLabel),
          termStartDate: String(rawCouple.termStartDate || defaults.settings.termStartDate),
          courses: rawCouple.courses,
          updatedAtIso: String(rawCouple.updatedAtIso || new Date().toISOString()),
        }
      : null;
  const mergedSettings = {
    ...defaults.settings,
    ...settings,
    totalWeeks: settings?.totalWeeks ?? defaults.settings.totalWeeks,
    termStartDate: settings?.termStartDate ?? defaults.settings.termStartDate,
    campusPreset: normalizeCampusPreset(
      parsed.settings?.campusPreset,
      defaults.settings.campusPreset
    ),
    customPeriods: normalizeCustomPeriods(
      parsed.settings?.customPeriods,
      defaults.settings.customPeriods
    ),
    themePreference: normalizeThemePreference(parsed.settings?.themePreference),
    appearance: {
      ...DEFAULT_SCHEDULE_APPEARANCE,
      ...settings?.appearance,
    },
    calendarOverrides: Array.isArray(parsed.settings?.calendarOverrides)
      ? parsed.settings.calendarOverrides
      : [],
  };
  const courses = Array.isArray(parsed.courses) ? parsed.courses : [];
  const exams = Array.isArray(parsed.exams) ? parsed.exams : [];
  const academicYear = String(parsed.academicYear || defaults.academicYear);
  const semesterCode = String(parsed.semesterCode || defaults.semesterCode);
  const termLabel = String(parsed.termLabel || defaults.termLabel);

  const rawArchives = normalizeTermArchives(parsed.termArchives);
  if (courses.length > 0 || exams.length > 0) {
    const currentKey = buildTermArchiveKey(academicYear, semesterCode);
    if (!rawArchives[currentKey]) {
      rawArchives[currentKey] = {
        termKey: currentKey,
        termLabel,
        academicYear,
        semesterCode,
        termStartDate: mergedSettings.termStartDate,
        courses,
        exams,
        updatedAtIso: parsed.lastSyncedAt || new Date().toISOString(),
      };
    }
  }

  return {
    ...defaults,
    ...parsed,
    schemaVersion: SCHEMA_VERSION,
    courses,
    exams,
    grades: Array.isArray(parsed.grades) ? parsed.grades : [],
    alarms: Array.isArray(parsed.alarms) ? parsed.alarms : [],
    coupleSchedule,
    graduationAudit: parsed.graduationAudit ?? null,
    lastScheduleDiff: parsed.lastScheduleDiff ?? null,
    emptyClassroomSnapshot: parsed.emptyClassroomSnapshot ?? null,
    campusSearchHistory: parsed.campusSearchHistory ?? null,
    termLabel,
    academicYear,
    semesterCode,
    termArchives: rawArchives,
    settings: mergedSettings,
  };
}
