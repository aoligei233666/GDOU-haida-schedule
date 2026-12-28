import {
  createDefaultSettings,
  isValidHHMM,
  deriveCurrentTermParams,
} from '../constants/gdouTimetable';
import {
  CampusPresetKey,
  CourseItem,
  PeriodTime,
  PersistedAppData,
  TermArchiveSnapshot,
  ThemePreference,
} from '../types/models';

export const SCHEMA_VERSION = 3;

const VALID_CAMPUS_PRESETS = new Set<CampusPresetKey>([
  'huguang_0810',
  'huguang_0800',
  'yangjiang',
  'custom',
]);

const VALID_THEME_PREFERENCES = new Set<ThemePreference>(['system', 'light', 'dark']);

export function normalizeCampusPreset(
  raw: unknown,
  fallback: CampusPresetKey = 'huguang_0810'
): CampusPresetKey {
  if (typeof raw === 'string' && VALID_CAMPUS_PRESETS.has(raw as CampusPresetKey)) {
    return raw as CampusPresetKey;
  }
  return fallback;
}

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (typeof raw === 'string' && VALID_THEME_PREFERENCES.has(raw as ThemePreference)) {
    return raw as ThemePreference;
  }
  return 'system';
}

export function normalizeCustomPeriods(raw: unknown, fallback: PeriodTime[]): PeriodTime[] {
  if (!Array.isArray(raw)) {
    return fallback.map((p) => ({ ...p }));
  }
  const valid = raw.filter(
    (p): p is PeriodTime =>
      Boolean(p) &&
      typeof p === 'object' &&
      typeof (p as PeriodTime).section === 'number' &&
      Number.isInteger((p as PeriodTime).section) &&
      (p as PeriodTime).section >= 1 &&
      (p as PeriodTime).section <= 16 &&
      typeof (p as PeriodTime).start === 'string' &&
      typeof (p as PeriodTime).end === 'string' &&
      isValidHHMM(p.start) && isValidHHMM(p.end) && p.start.trim() < p.end.trim()
  );
  if (!valid.length || valid.length !== raw.length || new Set(valid.map((p) => p.section)).size !== valid.length) {
    return fallback.map((p) => ({ ...p }));
  }
  return valid.map(({ section, start, end }) => ({ section, start: start.trim(), end: end.trim() }))
    .sort((a, b) => a.section - b.section);
}

export function normalizeTermArchives(raw: unknown): Record<string, TermArchiveSnapshot> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, TermArchiveSnapshot> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const snap = v as Partial<TermArchiveSnapshot>;
    if (!Array.isArray(snap.courses)) continue;
    out[k] = {
      termKey: String(snap.termKey || k),
      termLabel: String(snap.termLabel || k),
      academicYear: String(snap.academicYear || ''),
      semesterCode: String(snap.semesterCode || '3'),
      termStartDate: String(snap.termStartDate || ''),
      courses: snap.courses,
      exams: Array.isArray(snap.exams) ? snap.exams : [],
      updatedAtIso: String(snap.updatedAtIso || new Date().toISOString()),
    };
  }
  return out;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  const globalBuf = (
    globalThis as { Buffer?: { byteLength: (s: string, enc?: string) => number } }
  ).Buffer;
  if (globalBuf && typeof globalBuf.byteLength === 'function') {
    return globalBuf.byteLength(text, 'utf8');
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0;
    if (cp > 0xffff) i++;
    if (cp <= 0x7f) bytes += 1;
    else if (cp <= 0x7ff) bytes += 2;
    else if (cp <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

export function buildTermArchiveKey(academicYear: string, semesterCode: string): string {
  const y = String(academicYear ?? '').trim() || 'unknown';
  const s = String(semesterCode ?? '').trim() || '3';
  return `${y}-${s}`;
}

export function snapshotActiveTermToArchive(data: PersistedAppData): Record<string, TermArchiveSnapshot> {
  const nextArchives: Record<string, TermArchiveSnapshot> = { ...(data.termArchives ?? {}) };
  const key = buildTermArchiveKey(data.academicYear, data.semesterCode);
  if (data.courses.length > 0 || data.exams.length > 0 || nextArchives[key]) {
    nextArchives[key] = {
      termKey: key,
      termLabel: data.termLabel,
      academicYear: data.academicYear,
      semesterCode: data.semesterCode,
      termStartDate: data.settings.termStartDate,
      courses: data.courses,
      exams: data.exams,
      updatedAtIso: data.lastSyncedAt || new Date().toISOString(),
    };
  }
  return nextArchives;
}

export function mergeCourseCustomizations(
  previousCourses: CourseItem[],
  incomingCourses: CourseItem[]
): CourseItem[] {
  const byIdentity = new Map<string, CourseItem>();
  const makeKey = (c: CourseItem) =>
    `${c.name.trim()}|${c.code.trim()}|${c.dayOfWeek}|${c.startSection}-${c.endSection}`;
  const colorByName = new Map<string, number>();

  for (const prev of previousCourses) {
    if (prev.isManual) continue;
    const trimmedName = prev.name.trim();
    if (typeof prev.customColorIndex === 'number' && !colorByName.has(trimmedName)) {
      colorByName.set(trimmedName, prev.customColorIndex);
    }
    const hasCustom =
      Boolean(prev.customNote) ||
      Boolean(prev.customLocation) ||
      typeof prev.customColorIndex === 'number' ||
      Boolean(prev.todos && prev.todos.length > 0);
    if (!hasCustom) continue;
    byIdentity.set(makeKey(prev), prev);
  }

  // Track which previous customized slots are matched by exact identity,
  // and count unmatched incoming courses per name so we NEVER duplicate
  // slot-specific customLocation/customNote/todos onto a second slot of a multi-slot course.
  const matchedPrevKeys = new Set<string>();
  const unmatchedIncomingCountByName = new Map<string, number>();
  for (const inc of incomingCourses) {
    const key = makeKey(inc);
    if (byIdentity.has(key)) {
      matchedPrevKeys.add(key);
    } else {
      const name = inc.name.trim();
      unmatchedIncomingCountByName.set(name, (unmatchedIncomingCountByName.get(name) ?? 0) + 1);
    }
  }

  const unmatchedPrevByName = new Map<string, CourseItem[]>();
  for (const [key, prev] of byIdentity.entries()) {
    if (matchedPrevKeys.has(key)) continue;
    const name = prev.name.trim();
    const list = unmatchedPrevByName.get(name) ?? [];
    list.push(prev);
    unmatchedPrevByName.set(name, list);
  }

  return incomingCourses.map((inc) => {
    const exact = byIdentity.get(makeKey(inc));
    if (exact) {
      return {
        ...inc,
        customNote: exact.customNote,
        customLocation: exact.customLocation,
        customColorIndex: exact.customColorIndex,
        todos: exact.todos,
      };
    }

    const trimmedName = inc.name.trim();
    const unmatchedPrevList = unmatchedPrevByName.get(trimmedName);
    const unmatchedIncCount = unmatchedIncomingCountByName.get(trimmedName) ?? 0;

    // Strictly 1-to-1 unmatched course with the same name (e.g. rescheduled single-slot course)
    if (unmatchedPrevList && unmatchedPrevList.length === 1 && unmatchedIncCount === 1) {
      const single = unmatchedPrevList[0];
      return {
        ...inc,
        customNote: single.customNote,
        customLocation: single.customLocation,
        customColorIndex: single.customColorIndex,
        todos: single.todos,
      };
    }

    // Multi-slot course or ambiguous match: only preserve course-level customColorIndex
    const fallbackColor = colorByName.get(trimmedName);
    if (typeof fallbackColor === 'number') {
      return {
        ...inc,
        customColorIndex: fallbackColor,
      };
    }
    return inc;
  });
}

export function switchToArchivedTerm(data: PersistedAppData, targetTermKey: string): PersistedAppData {
  const archives = snapshotActiveTermToArchive(data);
  if (!Object.prototype.hasOwnProperty.call(archives, targetTermKey)) return data;
  const target = archives[targetTermKey];
  if (!target) return data;
  return {
    ...data,
    courses: target.courses,
    exams: target.exams,
    termLabel: target.termLabel,
    academicYear: target.academicYear,
    semesterCode: target.semesterCode,
    termArchives: archives,
    lastScheduleDiff: null,
    settings: {
      ...data.settings,
      termStartDate: target.termStartDate || data.settings.termStartDate,
    },
  };
}

export function createInitialAppData(now: Date = new Date()): PersistedAppData {
  const term = deriveCurrentTermParams(now);
  return {
    schemaVersion: SCHEMA_VERSION,
    courses: [],
    exams: [],
    grades: [],
    alarms: [],
    coupleSchedule: null,
    graduationAudit: null,
    lastScheduleDiff: null,
    emptyClassroomSnapshot: null,
    campusSearchHistory: null,
    termLabel: term.label,
    academicYear: term.xnm,
    semesterCode: term.xqm,
    termArchives: {},
    lastSyncedAt: null,
    lastSyncReceipt: null,
    settings: createDefaultSettings(now),
  };
}
