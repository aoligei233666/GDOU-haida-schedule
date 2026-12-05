import AsyncStorage from '@react-native-async-storage/async-storage';
import { setDynamicTermStartDates } from '../constants/gdouTimetable';
import { setDynamicCalendarPresets } from './academicCalendar';
import {
  RemoteCampusCalendarConfig,
  validateRemoteCalendarPayload,
} from './remoteCalendarParser';
import { buildCampusMirrorDownloadUrls } from './updateService';

export { validateRemoteCalendarPayload };
export type { RemoteCampusCalendarConfig };

const REMOTE_CALENDAR_CACHE_KEY = '@gdou_remote_calendar_v1';
export const REMOTE_CAMPUS_CALENDAR_URL =
  'https://raw.githubusercontent.com/aoligei233666/GDOU-haida-schedule/main/campus-calendar.json';

let cachedTermStartDates: Record<string, string> = {};

export function getRemoteTermStartDateOverride(xnm: string, xqm: string): string | null {
  const year = String(xnm).trim();
  const rawSem = String(xqm).trim();
  const normSem = rawSem === '1' ? '3' : rawSem === '2' ? '12' : rawSem;
  const val = cachedTermStartDates[`${year}-${normSem}`] ?? cachedTermStartDates[`${year}-${rawSem}`];
  return val && /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : null;
}

function applyRemoteCalendarConfig(cfg: RemoteCampusCalendarConfig): void {
  cachedTermStartDates = { ...cfg.termStartDates };
  setDynamicTermStartDates(cfg.termStartDates);
  setDynamicCalendarPresets(cfg.overrides);
}

export async function hydrateCachedRemoteCalendar(): Promise<RemoteCampusCalendarConfig | null> {
  try {
    const raw = await AsyncStorage.getItem(REMOTE_CALENDAR_CACHE_KEY);
    if (!raw) return null;
    const parsed = validateRemoteCalendarPayload(JSON.parse(raw));
    if (parsed) {
      applyRemoteCalendarConfig(parsed);
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function refreshRemoteCampusCalendar(
  signal?: AbortSignal
): Promise<RemoteCampusCalendarConfig | null> {
  const candidates = [
    REMOTE_CAMPUS_CALENDAR_URL,
    ...buildCampusMirrorDownloadUrls(REMOTE_CAMPUS_CALENDAR_URL),
  ];

  let validated: RemoteCampusCalendarConfig | null = null;
  for (const url of candidates) {
    if (signal?.aborted) return null;
    const ac = new AbortController();
    const onExtAbort = () => ac.abort();
    signal?.addEventListener('abort', onExtAbort, { once: true });
    const timer = setTimeout(() => ac.abort(), 6_000);
    try {
      const resp = await fetch(url, {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        signal: ac.signal,
      });
      if (!resp.ok) continue;
      const json = await resp.json();
      const parsed = validateRemoteCalendarPayload(json);
      if (!parsed) continue;
      validated = parsed;
      break;
    } catch {
      // Try next mirror
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExtAbort);
    }
  }

  if (!validated) return null;
  applyRemoteCalendarConfig(validated);
  try {
    await AsyncStorage.setItem(REMOTE_CALENDAR_CACHE_KEY, JSON.stringify(validated));
  } catch {
    // Non-fatal: remote config is already active in memory; do not retry network mirrors
  }
  return validated;
}
