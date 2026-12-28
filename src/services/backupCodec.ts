import appConfig from '../../app.json';
import { PersistedAppData, ScheduleWallpaperPreset } from '../types/models';
import { normalizePersistedData } from './persistedData';
import { SCHEMA_VERSION } from './storageHelpers';
import {
  findForbiddenCredentialKeys,
  sanitizeForZeroRetention,
} from './zeroRetentionSanitizer';

export const BACKUP_FORMAT_TAG = 'gdou-schedule-backup-v1';

const PORTABLE_WALLPAPER_PRESETS = new Set<ScheduleWallpaperPreset>([
  'none',
  'ocean_breeze',
  'sunset_xiashan',
  'mist_huguang',
  'sakura_couple',
  'deep_sea',
]);

function normalizePortableWallpaperPreset(raw: unknown): ScheduleWallpaperPreset {
  if (raw === 'custom_photo') return 'none';
  if (typeof raw === 'string' && PORTABLE_WALLPAPER_PRESETS.has(raw as ScheduleWallpaperPreset)) {
    return raw as ScheduleWallpaperPreset;
  }
  return 'none';
}

export interface GdouLocalBackupEnvelope {
  format: typeof BACKUP_FORMAT_TAG;
  appVersion: string;
  exportedAtIso: string;
  data: PersistedAppData;
}

// Called only on a sanitized deep copy, never on the live state.
function makePortable(data: PersistedAppData): PersistedAppData {
  const appearance = data.settings.appearance;
  delete appearance.customBackgroundUri;
  appearance.wallpaperPreset = normalizePortableWallpaperPreset(appearance.wallpaperPreset);
  for (const alarm of data.alarms) {
    delete alarm.notificationId;
    delete alarm.systemAlarmId;
    alarm.enabled = false;
  }
  for (const courses of [
    data.courses,
    ...Object.values(data.termArchives ?? {}).map((term) => term.courses),
    data.coupleSchedule?.courses ?? [],
    data.campusSearchHistory?.courses ?? [],
  ]) {
    for (const course of courses) {
      for (const todo of course.todos ?? []) delete todo.notificationId;
    }
  }
  return data;
}

export function buildZeroRetentionBackupEnvelope(
  data: PersistedAppData,
  now: Date = new Date()
): GdouLocalBackupEnvelope {
  const envelope: GdouLocalBackupEnvelope = {
    format: BACKUP_FORMAT_TAG,
    appVersion: appConfig.expo.version,
    exportedAtIso: now.toISOString(),
    data: makePortable(sanitizeForZeroRetention({ ...data, schemaVersion: SCHEMA_VERSION })),
  };
  const forbidden = findForbiddenCredentialKeys(envelope);
  if (forbidden.length > 0) {
    throw new Error(`备份安全阻断：检测到敏感字段 ${forbidden.join(', ')}`);
  }
  return envelope;
}

export function parseAndValidateBackupJson(rawText: string): {
  data: PersistedAppData;
  exportedAtIso?: string;
  summary: {
    coursesCount: number;
    examsCount: number;
    gradesCount: number;
    archivedTermsCount: number;
    hasCouple: boolean;
  };
} {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    throw new Error('备份内容为空，请粘贴或选择有效的 .gdoubackup.json 文件');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式，请检查是否完整复制');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('备份文件结构无效');
  }
  const obj = parsed as Record<string, unknown>;
  let rawData: Partial<PersistedAppData>;
  let exportedAtIso: string | undefined;

  if (obj.format === BACKUP_FORMAT_TAG && obj.data && typeof obj.data === 'object') {
    rawData = obj.data as Partial<PersistedAppData>;
    exportedAtIso = typeof obj.exportedAtIso === 'string' ? obj.exportedAtIso : undefined;
  } else if (Array.isArray(obj.courses) || Array.isArray(obj.grades) || Array.isArray(obj.exams)) {
    rawData = obj as Partial<PersistedAppData>;
  } else {
    throw new Error('未识别的海大课表备份格式（缺少 courses / exams / grades 数据）');
  }

  const normalized = makePortable(normalizePersistedData(rawData));

  return {
    data: normalized,
    exportedAtIso,
    summary: {
      coursesCount: normalized.courses.length,
      examsCount: normalized.exams.length,
      gradesCount: normalized.grades.length,
      archivedTermsCount: Object.keys(normalized.termArchives ?? {}).length,
      hasCouple: Boolean(normalized.coupleSchedule),
    },
  };
}
