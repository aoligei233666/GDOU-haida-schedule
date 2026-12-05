import { CalendarDayOverride } from '../types/models';
import { parseLocalDateStrict } from './scheduleParser';

export interface RemoteCampusCalendarConfig {
  schemaVersion: number;
  updatedAt: string;
  source?: string;
  termStartDates: Record<string, string>;
  overrides: CalendarDayOverride[];
}

export function validateRemoteCalendarPayload(raw: unknown): RemoteCampusCalendarConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const hasExplicitOverridesArray = Array.isArray(obj.overrides);
  const overridesRaw = hasExplicitOverridesArray ? (obj.overrides as unknown[]) : [];
  const validOverrides: CalendarDayOverride[] = [];
  for (const item of overridesRaw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const date = String(o.date ?? '').trim();
    const kind = o.kind;
    const label = String(o.label ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseLocalDateStrict(date) || !label) continue;
    if (kind !== 'holiday' && kind !== 'makeup' && kind !== 'event') continue;

    const mappedDayOfWeek =
      typeof o.mappedDayOfWeek === 'number' &&
      Number.isInteger(o.mappedDayOfWeek) &&
      o.mappedDayOfWeek >= 1 &&
      o.mappedDayOfWeek <= 7
        ? o.mappedDayOfWeek
        : undefined;
    if (kind === 'makeup' && mappedDayOfWeek === undefined) continue;

    const mappedWeek =
      typeof o.mappedWeek === 'number' &&
      Number.isInteger(o.mappedWeek) &&
      o.mappedWeek >= 1 &&
      o.mappedWeek <= 30
        ? o.mappedWeek
        : undefined;

    validOverrides.push({
      date,
      kind,
      label,
      mappedDayOfWeek,
      mappedWeek,
      isPreset: true,
    });
  }

  const termStartDates: Record<string, string> = {};
  if (obj.termStartDates && typeof obj.termStartDates === 'object' && !Array.isArray(obj.termStartDates)) {
    for (const [k, v] of Object.entries(obj.termStartDates as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const trimmed = v.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) && parseLocalDateStrict(trimmed)) {
        termStartDates[k.trim()] = trimmed;
      }
    }
  }

  const updatedAt = String(obj.updatedAt ?? '').trim();
  const explicitEmptyConfig =
    hasExplicitOverridesArray && overridesRaw.length === 0 && updatedAt.length > 0;

  if (
    validOverrides.length === 0 &&
    Object.keys(termStartDates).length === 0 &&
    !explicitEmptyConfig
  ) {
    return null;
  }

  return {
    schemaVersion: Number(obj.schemaVersion ?? 1),
    updatedAt,
    source: typeof obj.source === 'string' ? obj.source : undefined,
    termStartDates,
    overrides: validOverrides,
  };
}
