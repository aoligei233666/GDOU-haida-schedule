import {
  buildCampusCourseSearchParams,
  buildEmptyClassroomQueryParams,
  buildExamParamVariants,
  buildGradeQueryParams,
  DEFAULT_DESKTOP_UA,
  GDOU_AUTH_PATHS,
  GDOU_AUTH_WFW_BASE,
  GDOU_JW_PATHS,
  GDOU_JW_PREFIXES,
  GDOU_JW_SSO_SERVICE,
  GDOU_WFW_ORIGIN,
  healWfwWrongSsoUrl,
  upgradeGdouHttpToHttps,
} from '../../constants/gdouEndpoints';
import {
  deriveCurrentTermParams,
  getDefaultTermStartDateForTerm,
} from '../../constants/gdouTimetable';
import {
  CampusCourseSearchQuery,
  CampusCourseSearchResult,
  CourseItem,
  EmptyClassroomQueryParams,
  EmptyClassroomSnapshot,
  ExamItem,
  GradeItem,
  GraduationAuditReport,
  PeriodTime,
} from '../../types/models';
import {
  buildLocalEstimatedGraduationAudit,
  OFFICIAL_CAMPUS_COURSE_SOURCE_LABEL,
  OFFICIAL_EMPTY_ROOM_SOURCE_LABEL,
  parseEmptyClassroomOptionsHtml,
  parseZfCampusCourseSearchResponse,
  parseZfEmptyClassroomsResponse,
  parseZfGraduationAuditResponse,
} from '../campusToolsParser';
import { parseZfExamResponse } from '../examParser';
import {
  OFFICIAL_GRADE_DETAIL_SOURCE_LABEL,
  parseZfGradesResponse,
  parseZfGradeSubScoresResponse,
} from '../gradeParser';
import {
  computeTermWeek,
  getTodayDayOfWeek,
  parseZfPeriodTimesResponse,
  parseZfScheduleResponse,
} from '../scheduleParser';
import { sanitizeEndpointUrl } from '../zeroRetentionSanitizer';
import {
  createAbortError,
  createBoundedSyncController,
  encodeFormBody,
  fetchWithTimeout,
  isAccountLockedMessage,
  parseSelectedOption,
  sleepAbortable,
} from './httpClient';
import {
  AuthRequestOptions,
  MAX_EXAM_QUERY_ATTEMPTS,
  PreparedAuthSession,
  SyncTermOverride,
} from './types';

class AccountLockedError extends Error {}

function rethrowSyncInterruption(error: unknown, signal?: AbortSignal): void {
  if (signal?.aborted || error instanceof AccountLockedError ||
      (error instanceof Error && error.name === 'AbortError')) throw error;
}

function fetchJwText(url: string, init: RequestInit, options: AuthRequestOptions) {
  return fetchWithTimeout(url, init, options, async (response) => {
    const text = await response.text();
    // Course titles and page scripts can also contain the word “锁定”.
    if (isAccountLockedMessage(text) && !/"(?:kbList|items|rows)"\s*:\s*\[\s*\{/.test(text) &&
        isAccountLockedMessage(text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''))) {
      throw new AccountLockedError('教务系统提示账号已锁定或冻结，已停止同步，请通过学校官方渠道核实。');
    }
    return { ok: response.ok, status: response.status, text };
  });
}

export async function detectJwPrefixAndTerm(
  jwBaseUrl: string,
  override?: SyncTermOverride,
  options: AuthRequestOptions = {}
): Promise<{ prefix: string; xnm: string; xqm: string; termLabel: string }> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const derived = deriveCurrentTermParams();
  let chosenPrefix = '';
  let detectedXnm = override?.xnm || '';
  let detectedXqm = override?.xqm || '';

  for (const prefix of GDOU_JW_PREFIXES) {
    try {
      const url = `${jwBaseUrl}${prefix}${GDOU_JW_PATHS.scheduleIndex}`;
      const resp = await fetchJwText(
        url,
        {
          method: 'GET',
          credentials: 'include',
          headers: { 'User-Agent': ua },
        },
        options
      );
      if (!resp.ok) continue;
      const html = resp.text;
      if (html.includes('pwdEncryptSalt') || html.includes('统一身份认证平台')) {
        continue;
      }
      if (html.includes('xnm') || html.includes('xskbcx') || html.includes('课表')) {
        chosenPrefix = prefix;
        if (!detectedXnm) {
          detectedXnm = parseSelectedOption(html, 'xnm') || '';
        }
        if (!detectedXqm) {
          detectedXqm = parseSelectedOption(html, 'xqm') || '';
        }
        break;
      }
    } catch (err) {
      rethrowSyncInterruption(err, options.signal);
    }
  }

  const xnm = detectedXnm || derived.xnm;
  const xqm = detectedXqm || derived.xqm;
  const semText =
    xqm === '3' ? '第1学期' : xqm === '12' ? '第2学期' : xqm === '16' ? '第3学期' : '当前学期';
  const yearNum = parseInt(xnm, 10);
  const termLabel = Number.isFinite(yearNum)
    ? `${yearNum}-${yearNum + 1}学年 ${semText}`
    : derived.label;

  return { prefix: chosenPrefix, xnm, xqm, termLabel };
}

export async function fetchJwScheduleJson(
  jwBaseUrl: string,
  prefix: string,
  xnm: string,
  xqm: string,
  options: AuthRequestOptions = {}
): Promise<unknown> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const url = `${jwBaseUrl}${prefix}${GDOU_JW_PATHS.scheduleQuery}`;
  const resp = await fetchJwText(
    url,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'User-Agent': ua,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01',
      },
      body: encodeFormBody({ xnm, xqm, kzlx: 'ck', xsdm: '' }),
    },
    options
  );
  const text = resp.text;
  const trimmed = text.trim();
  if (
    !resp.ok ||
    resp.status === 901 ||
    !trimmed ||
    trimmed.includes('统一身份认证') ||
    trimmed.includes('pwdEncryptSalt') ||
    trimmed.includes('reAuthParams') ||
    (!trimmed.startsWith('{') && !trimmed.startsWith('['))
  ) {
    throw new Error(`教务系统会话尚未激活 (HTTP ${resp.status})，请重试或切换“官网无痕网页同步”`);
  }
  return JSON.parse(trimmed);
}

export async function fetchJwExamJson(
  jwBaseUrl: string,
  prefix: string,
  xnm: string,
  xqm: string,
  options: AuthRequestOptions = {}
): Promise<{ data: unknown; queryWarning?: string }> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const endpoints = GDOU_JW_PATHS.examQueries.map((p) => `${jwBaseUrl}${prefix}${p}`);
  const paramVariants = buildExamParamVariants(xnm, xqm);
  let lastError: string | undefined;
  let attempts = 0;
  let receivedEmptyList = false;

  outer: for (const endpoint of endpoints) {
    for (const bodyParams of paramVariants) {
      if (attempts >= MAX_EXAM_QUERY_ATTEMPTS) break outer;
      if (attempts > 0) {
        await sleepAbortable(200, options.signal);
      }
      attempts++;
      try {
        const resp = await fetchJwText(
          endpoint,
          {
            method: 'POST',
            credentials: 'include',
            headers: {
              'User-Agent': ua,
              'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json, text/javascript, */*; q=0.01',
            },
            body: encodeFormBody(bodyParams),
          },
          options
        );
        if (resp.status === 401 || resp.status === 403 || resp.status === 429 || resp.status === 901) {
          lastError = `HTTP ${resp.status}`;
          break outer;
        }
        if (resp.status === 404 || resp.status === 405 || resp.status >= 500) {
          lastError = `HTTP ${resp.status}`;
          break;
        }
        if (!resp.ok) {
          lastError = `HTTP ${resp.status}`;
          continue;
        }
        const text = resp.text.trim();
        if (!text.startsWith('{') && !text.startsWith('[')) continue;
        const parsed = JSON.parse(text);
        const rows = Array.isArray(parsed) ? parsed : parsed?.items ?? parsed?.rows;
        if (!Array.isArray(rows)) continue;
        if (rows.length > 0) {
          if (parseZfExamResponse(rows).length > 0) return { data: rows };
          lastError = '未识别考试记录';
          continue;
        }
        receivedEmptyList = true;
      } catch (err) {
        rethrowSyncInterruption(err, options.signal);
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  }
  return {
    data: { items: [] },
    queryWarning: receivedEmptyList ? undefined :
      `考试安排未能核实（${lastError || '未收到有效列表'}），保留该学期已有考试。`,
  };
}

export async function fetchJwPeriodTimesJson(
  jwBaseUrl: string,
  prefix: string,
  xnm: string,
  xqm: string,
  campusId?: string,
  options: AuthRequestOptions = {}
): Promise<PeriodTime[]> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const endpoint = `${jwBaseUrl}${prefix}${GDOU_JW_PATHS.periodTimes}`;
  const paramVariants: Record<string, string>[] = [
    { xnm, xqm, xqh_id: campusId || '1' },
    { xnm, xqm },
  ];

  for (const params of paramVariants) {
    try {
      const resp = await fetchJwText(
        endpoint,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'User-Agent': ua,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*; q=0.01',
          },
          body: encodeFormBody(params),
        },
        { ...options, timeoutMs: Math.min(options.timeoutMs ?? 12_000, 12_000) }
      );
      if (!resp.ok) continue;
      const text = resp.text.trim();
      if (!text.startsWith('{') && !text.startsWith('[')) continue;
      const parsed = parseZfPeriodTimesResponse(JSON.parse(text));
      if (parsed.length >= 8) {
        return parsed;
      }
    } catch (err) {
      rethrowSyncInterruption(err, options.signal);
    }
  }
  return [];
}

export async function fetchJwGradesJson(
  jwBaseUrl: string,
  prefix: string,
  options: AuthRequestOptions = {}
): Promise<{ data: unknown; queryWarning?: string }> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const endpoints = GDOU_JW_PATHS.gradeQueries.map((p) => `${jwBaseUrl}${prefix}${p}`);
  const body = encodeFormBody(buildGradeQueryParams());
  let lastError: string | undefined;

  for (const endpoint of endpoints) {
    try {
      const resp = await fetchJwText(
        endpoint,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'User-Agent': ua,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*; q=0.01',
          },
          body,
        },
        options
      );
      if (!resp.ok) {
        lastError = `HTTP ${resp.status}`;
        continue;
      }
      const text = resp.text.trim();
      if (text.startsWith('{')) {
        return { data: JSON.parse(text) };
      }
    } catch (err) {
      rethrowSyncInterruption(err, options.signal);
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    data: { items: [] },
    queryWarning: lastError ? `成绩查询接口未返回有效 JSON (${lastError})` : undefined,
  };
}


function derivePreviousTerm(
  xnm: string,
  xqm: string
): { xnm: string; xqm: string; label: string } | null {
  const y = parseInt(xnm, 10);
  if (!Number.isFinite(y)) return null;
  if (xqm === '3') {
    return { xnm: String(y - 1), xqm: '12', label: `${y - 1}-${y}学年 第2学期` };
  }
  return { xnm: String(y), xqm: '3', label: `${y}-${y + 1}学年 第1学期` };
}

export async function fetchJwGradeSubScoresBatch(
  jwBaseUrl: string,
  prefix: string,
  grades: GradeItem[],
  options: AuthRequestOptions = {}
): Promise<GradeItem[]> {
  if (grades.length === 0) return grades;
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const nowIso = new Date().toISOString();
  // Cap to 16 most recent grades that have a `jxbId` so full sync stays fast & bounded
  const candidates = grades.filter((g) => Boolean(g.jxbId && g.rawXnm && g.rawXqm)).slice(0, 16);
  if (candidates.length === 0) return grades;

  const subScoreById = new Map<string, GradeItem['subScores']>();
  const BATCH_SIZE = 4;

  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    if (options.signal?.aborted) throw createAbortError('已取消本次同步操作');
    const chunk = candidates.slice(i, i + BATCH_SIZE);
    await Promise.all(
      chunk.map(async (grade) => {
        for (const detailPath of GDOU_JW_PATHS.gradeDetailQueries) {
          try {
            const resp = await fetchJwText(
              `${jwBaseUrl}${prefix}${detailPath}`,
              {
                method: 'POST',
                credentials: 'include',
                headers: {
                  'User-Agent': ua,
                  'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                  'X-Requested-With': 'XMLHttpRequest',
                  Accept: 'text/html,application/json,*/*;q=0.8',
                },
                body: encodeFormBody({
                  xnm: grade.rawXnm || '',
                  xqm: grade.rawXqm || '',
                  jxb_id: grade.jxbId || '',
                  kcmc: grade.courseName,
                }),
              },
              { ...options, timeoutMs: 6_000 }
            );
            if (!resp.ok) continue;
            const rawText = resp.text.trim();
            if (!rawText || rawText.includes('pwdEncryptSalt')) continue;
            const parsed = parseZfGradeSubScoresResponse(rawText);
            if (parsed.length > 0) {
              subScoreById.set(grade.id, parsed);
              return;
            }
          } catch (err) {
            rethrowSyncInterruption(err, options.signal);
          }
        }
      })
    );
  }

  return grades.map((g) => {
    const found = subScoreById.get(g.id);
    if (found && found.length > 0) {
      return {
        ...g,
        subScores: found,
        subScoreSource: 'official_zf_detail' as const,
        subScoreSourceLabel: OFFICIAL_GRADE_DETAIL_SOURCE_LABEL,
        subScoreSyncedAtIso: nowIso,
      };
    }
    return g;
  });
}

export async function fetchJwGraduationAudit(
  jwBaseUrl: string,
  prefix: string,
  grades: GradeItem[],
  options: AuthRequestOptions = {}
): Promise<GraduationAuditReport> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const nowIso = new Date().toISOString();

  // 1) Try official 正方 学业情况 / 培养方案 tree JSON endpoints first
  for (const treePath of GDOU_JW_PATHS.curriculumTreeQueries) {
    try {
      const resp = await fetchJwText(
        `${jwBaseUrl}${prefix}${treePath}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'User-Agent': ua,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/html, */*;q=0.8',
          },
          body: encodeFormBody({
            xfyqjd_id: '',
            cjlrxn: '',
            cjlrxq: '',
            bkcjlrxn: '',
            bkcjlrxq: '',
            xscjcx: '1',
          }),
        },
        { ...options, timeoutMs: 8_000 }
      );
      if (!resp.ok) continue;
      const text = resp.text.trim();
      if (!text || text.includes('pwdEncryptSalt')) continue;
      const parsed = parseZfGraduationAuditResponse(text, nowIso);
      if (parsed && (parsed.modules.length > 0 || parsed.totalRequiredCredits !== null)) {
        return parsed;
      }
    } catch (err) {
      rethrowSyncInterruption(err, options.signal);
    }
  }

  // 2) Fallback: GET `/xsxy/xsxyqk_cxXsxyqkIndex.html` HTML summary page
  try {
    const htmlResp = await fetchJwText(
      `${jwBaseUrl}${prefix}${GDOU_JW_PATHS.curriculumIndex}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: {
          'User-Agent': ua,
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        },
      },
      { ...options, timeoutMs: 8_000 }
    );
    if (htmlResp.ok) {
      const html = htmlResp.text;
      if (html && !html.includes('pwdEncryptSalt')) {
        const parsed = parseZfGraduationAuditResponse(html, nowIso);
        if (parsed && (parsed.modules.length > 0 || parsed.totalRequiredCredits !== null)) {
          return parsed;
        }
      }
    }
  } catch (err) {
    rethrowSyncInterruption(err, options.signal);
  }

  // 3) Honest, explicitly labeled local fallback from synced grades (never pretends to be official plan)
  return buildLocalEstimatedGraduationAudit(grades, nowIso);
}

export async function fetchJwEmptyClassrooms(
  jwBaseUrl: string,
  prefix: string,
  rawParams: EmptyClassroomQueryParams,
  options: AuthRequestOptions = {}
): Promise<EmptyClassroomSnapshot> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const nowIso = new Date().toISOString();
  let filterOptions: EmptyClassroomSnapshot['filterOptions'];

  // 1) Fetch filter dropdowns (campuses, buildings, room types) from `/cdjy/cdjy_cxKxcdlb.html`
  try {
    const indexResp = await fetchJwText(
      `${jwBaseUrl}${prefix}${GDOU_JW_PATHS.emptyClassroomIndex}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: {
          'User-Agent': ua,
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        },
      },
      { ...options, timeoutMs: 10_000 }
    );
    if (indexResp.ok) {
      const html = indexResp.text;
      if (html && !html.includes('pwdEncryptSalt')) {
        filterOptions = parseEmptyClassroomOptionsHtml(html);
      }
    }
  } catch (err) {
    rethrowSyncInterruption(err, options.signal);
  }

  const effectiveParams: EmptyClassroomQueryParams = {
    ...rawParams,
    campusId: rawParams.campusId || filterOptions?.campuses?.[0]?.id || '',
    sections: rawParams.sections.length > 0 ? rawParams.sections : [1, 2],
  };

  const queryBody = encodeFormBody(buildEmptyClassroomQueryParams(effectiveParams));
  const resp = await fetchJwText(
    `${jwBaseUrl}${prefix}${GDOU_JW_PATHS.emptyClassroomQuery}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'User-Agent': ua,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*;q=0.01',
      },
      body: queryBody,
    },
    { ...options, timeoutMs: 15_000 }
  );

  const text = resp.text.trim();
  if (
    resp.status === 901 ||
    text.includes('pwdEncryptSalt') ||
    text.includes('统一身份认证') ||
    text.includes('reAuthParams')
  ) {
    throw new Error(`空教室查询会话未激活 (HTTP ${resp.status})，请重试或切换「官网无痕网页」`);
  }
  if (!resp.ok) {
    throw new Error(`空教室查询接口返回异常 (HTTP ${resp.status})，请稍后重试`);
  }

  let rooms: EmptyClassroomSnapshot['rooms'] = [];
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      rooms = parseZfEmptyClassroomsResponse(JSON.parse(text));
    } catch {
      throw new Error('空教室查询返回数据格式异常，请稍后重试');
    }
  } else if (text) {
    throw new Error(`空教室查询返回了非 JSON 响应 (HTTP ${resp.status})，教务会话可能已失效`);
  }

  const campusName = filterOptions?.campuses.find((c) => c.id === effectiveParams.campusId)?.name;
  const buildingName = filterOptions?.buildings.find((b) => b.id === effectiveParams.buildingId)?.name;

  return {
    queriedAtIso: nowIso,
    sourceLabel: OFFICIAL_EMPTY_ROOM_SOURCE_LABEL,
    params: effectiveParams,
    campusName,
    buildingName,
    rooms,
    filterOptions,
  };
}

export async function fetchJwCampusCourses(
  jwBaseUrl: string,
  prefix: string,
  query: CampusCourseSearchQuery,
  options: AuthRequestOptions = {}
): Promise<CampusCourseSearchResult> {
  const ua = options.userAgent ?? DEFAULT_DESKTOP_UA;
  const nowIso = new Date().toISOString();
  const body = encodeFormBody(buildCampusCourseSearchParams(query));
  let hadValidJsonResponse = false;
  let sawSessionExpiredStatus = 0;
  let lastError: string | undefined;

  for (const endpoint of GDOU_JW_PATHS.campusCourseQueries) {
    try {
      const resp = await fetchJwText(
        `${jwBaseUrl}${prefix}${endpoint}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'User-Agent': ua,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*;q=0.01',
          },
          body,
        },
        { ...options, timeoutMs: 15_000 }
      );
      const text = resp.text.trim();
      if (
        resp.status === 901 ||
        text.includes('pwdEncryptSalt') ||
        text.includes('统一身份认证') ||
        text.includes('reAuthParams')
      ) {
        sawSessionExpiredStatus = resp.status || 901;
        lastError = `HTTP ${sawSessionExpiredStatus}`;
        break;
      }
      if (!resp.ok) {
        lastError = `HTTP ${resp.status}`;
        continue;
      }
      if (!text || (!text.startsWith('{') && !text.startsWith('['))) {
        lastError = `非 JSON 响应 (HTTP ${resp.status})`;
        continue;
      }
      const parsedJson = JSON.parse(text);
      hadValidJsonResponse = true;
      const courses = parseZfCampusCourseSearchResponse(parsedJson);
      if (courses.length > 0) {
        return {
          queriedAtIso: nowIso,
          sourceLabel: OFFICIAL_CAMPUS_COURSE_SOURCE_LABEL,
          query,
          courses,
          endpointUsed: sanitizeEndpointUrl(endpoint),
        };
      }
    } catch (err) {
      rethrowSyncInterruption(err, options.signal);
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (sawSessionExpiredStatus) {
    throw new Error(
      `全校课表检索会话未激活 (HTTP ${sawSessionExpiredStatus})，请重试或切换「官网无痕网页」`
    );
  }
  if (!hadValidJsonResponse) {
    throw new Error(
      `全校课表检索接口返回异常${lastError ? ` (${lastError})` : ''}，请稍后重试或切换「官网无痕网页」`
    );
  }

  return {
    queriedAtIso: nowIso,
    sourceLabel: OFFICIAL_CAMPUS_COURSE_SOURCE_LABEL,
    query,
    courses: [],
  };
}

export function computeClampedTeachingWeek(
  academicYear: string,
  semesterCode: string,
  now: Date = new Date()
): number {
  const startDate = getDefaultTermStartDateForTerm(academicYear, semesterCode);
  if (!startDate) return 1;
  const week = computeTermWeek(startDate, now);
  return Math.max(1, Math.min(20, week));
}

async function recoverJwSessionViaCas(
  session: PreparedAuthSession,
  options: AuthRequestOptions = {}
): Promise<void> {
  const retryCasBase = session.isWebVpn
    ? session.authOrigin === GDOU_AUTH_WFW_BASE
      ? GDOU_AUTH_WFW_BASE
      : GDOU_WFW_ORIGIN
    : session.authOrigin;
  const retryResp = await fetchWithTimeout(
    `${retryCasBase}${GDOU_AUTH_PATHS.login}?service=${encodeURIComponent(GDOU_JW_SSO_SERVICE)}`,
    {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
      headers: {
        'User-Agent': options.userAgent ?? DEFAULT_DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    },
    options
  );
  if (retryResp.status >= 300 && retryResp.status < 400) {
    const retryLoc = (retryResp.headers.get('location') || '').trim();
    if (retryLoc) {
      const up = upgradeGdouHttpToHttps(retryLoc) ?? retryLoc;
      const wrapped = session.isWebVpn ? healWfwWrongSsoUrl(up, true) ?? up : up;
      await fetchWithTimeout(
        wrapped,
        {
          method: 'GET',
          credentials: 'include',
          headers: {
            'User-Agent': options.userAgent ?? DEFAULT_DESKTOP_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        },
        options
      );
    }
  }
}

export function guessCurrentSectionBlock(): number[] {
  const h = new Date().getHours();
  if (h < 10) return [1, 2];
  if (h < 12) return [3, 4];
  if (h < 16) return [5, 6];
  if (h < 18) return [7, 8];
  return [9, 10];
}

export async function pullAllJwData(
  session: PreparedAuthSession,
  steps: string[],
  log: (msg: string) => void,
  termOverride?: SyncTermOverride,
  options: AuthRequestOptions = {}
): Promise<{
  prefix: string;
  courses: CourseItem[];
  exams: ExamItem[];
  examQueryFailed?: boolean;
  grades: GradeItem[];
  syncedPeriods?: PeriodTime[];
  detectedCampus?: string;
  graduationAudit?: GraduationAuditReport;
  emptyClassroomSnapshot?: EmptyClassroomSnapshot;
  campusSearchResult?: CampusCourseSearchResult;
  termLabel: string;
  academicYear: string;
  semesterCode: string;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const job = options.job;
  let { prefix, xnm, xqm, termLabel } = await detectJwPrefixAndTerm(
    session.jwBaseUrl,
    termOverride,
    options
  );
  log(`5. 已锁定目标学期：${termLabel} (xnm=${xnm}, xqm=${xqm})`);

  // Auxiliary Job A: On-demand ephemeral Empty Classroom Query (with 1-shot HTTP 901 CAS->JWXT recovery)
  if (job?.kind === 'empty_classroom') {
    const runEmptyClassroom = async () => {
      const queryParams: EmptyClassroomQueryParams = {
        ...job.params,
        xnm: job.params.xnm || xnm,
        xqm: job.params.xqm || xqm,
      };
      return fetchJwEmptyClassrooms(session.jwBaseUrl, prefix, queryParams, options);
    };
    log(
      `6. 正在查询第 ${job.params.week} 周 · 周${job.params.dayOfWeek} · 第 ${job.params.sections.join(',')} 节空教室...`
    );
    let snapshot: EmptyClassroomSnapshot;
    try {
      snapshot = await runEmptyClassroom();
    } catch (firstErr) {
      rethrowSyncInterruption(firstErr, options.signal);
      const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (errMsg.includes('901') || errMsg.includes('会话未激活') || errMsg.includes('会话可能已失效')) {
        await recoverJwSessionViaCas(session, options);
        const redetected = await detectJwPrefixAndTerm(session.jwBaseUrl, termOverride, options);
        prefix = redetected.prefix;
        xnm = redetected.xnm;
        xqm = redetected.xqm;
        termLabel = redetected.termLabel;
        snapshot = await runEmptyClassroom();
      } else {
        throw firstErr;
      }
    }
    log(`7. 空教室查询完成：共找到 ${snapshot.rooms.length} 间可用空闲教室`);
    return {
      prefix,
      courses: [],
      exams: [],
      grades: [],
      emptyClassroomSnapshot: snapshot,
      termLabel,
      academicYear: xnm,
      semesterCode: xqm,
      warnings,
    };
  }

  // Auxiliary Job B: On-demand ephemeral Campus-Wide / Teacher / Class Course Search (with 1-shot HTTP 901 recovery)
  if (job?.kind === 'campus_search') {
    const runCampusSearch = async () => {
      const query: CampusCourseSearchQuery = {
        ...job.query,
        xnm: job.query.xnm || xnm,
        xqm: job.query.xqm || xqm,
      };
      return fetchJwCampusCourses(session.jwBaseUrl, prefix, query, options);
    };
    log(`6. 正在检索全校/教师/班级课表（关键词：${job.query.keyword || job.query.teacher || job.query.className || '全部'}）...`);
    let searchRes: CampusCourseSearchResult;
    try {
      searchRes = await runCampusSearch();
    } catch (firstErr) {
      rethrowSyncInterruption(firstErr, options.signal);
      const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (errMsg.includes('901') || errMsg.includes('会话未激活')) {
        await recoverJwSessionViaCas(session, options);
        const redetected = await detectJwPrefixAndTerm(session.jwBaseUrl, termOverride, options);
        prefix = redetected.prefix;
        xnm = redetected.xnm;
        xqm = redetected.xqm;
        termLabel = redetected.termLabel;
        searchRes = await runCampusSearch();
      } else {
        throw firstErr;
      }
    }
    log(`7. 全校课表检索完成：命中 ${searchRes.courses.length} 条开课记录`);
    return {
      prefix,
      courses: [],
      exams: [],
      grades: [],
      campusSearchResult: searchRes,
      termLabel,
      academicYear: xnm,
      semesterCode: xqm,
      warnings,
    };
  }

  let rawSchedule: unknown;
  try {
    rawSchedule = await fetchJwScheduleJson(session.jwBaseUrl, prefix, xnm, xqm, options);
  } catch (firstErr) {
    rethrowSyncInterruption(firstErr, options.signal);
    // Automatic 1-shot CAS->JWXT ticket recovery if JWXT returned HTTP 901 before cookie settled
    await recoverJwSessionViaCas(session, options);
    const redetected = await detectJwPrefixAndTerm(session.jwBaseUrl, termOverride, options);
    prefix = redetected.prefix;
    xnm = redetected.xnm;
    xqm = redetected.xqm;
    termLabel = redetected.termLabel;
    rawSchedule = await fetchJwScheduleJson(session.jwBaseUrl, prefix, xnm, xqm, options);
  }
  let parsedSchedule = parseZfScheduleResponse(rawSchedule);

  // If current default term hasn't published courses yet and user didn't force a term, auto-fallback to previous term
  if (parsedSchedule.courses.length === 0 && !termOverride?.xnm && !termOverride?.xqm) {
    const prev = derivePreviousTerm(xnm, xqm);
    if (prev) {
      try {
        const prevRaw = await fetchJwScheduleJson(
          session.jwBaseUrl,
          prefix,
          prev.xnm,
          prev.xqm,
          options
        );
        const prevParsed = parseZfScheduleResponse(prevRaw);
        if (prevParsed.courses.length > 0) {
          xnm = prev.xnm;
          xqm = prev.xqm;
          termLabel = prevParsed.termLabel || prev.label;
          rawSchedule = prevRaw;
          parsedSchedule = prevParsed;
          log(`5b. 当前默认学期暂无排课，已自动切换至上一学期：${termLabel}`);
        }
      } catch (err) {
        rethrowSyncInterruption(err, options.signal);
      }
    }
  }
  if (parsedSchedule.warnings.length > 0) {
    warnings.push(...parsedSchedule.warnings);
  }

  const syncedPeriods = await fetchJwPeriodTimesJson(
    session.jwBaseUrl,
    prefix,
    xnm,
    xqm,
    parsedSchedule.campusId,
    options
  );
  log(
    syncedPeriods.length >= 8
      ? `6. 课表解析完成：共 ${parsedSchedule.courses.length} 项教学安排（已同步教务官方 ${syncedPeriods.length} 节作息时间）`
      : `6. 课表解析完成：共 ${parsedSchedule.courses.length} 项教学安排`
  );

  const examRes = await fetchJwExamJson(session.jwBaseUrl, prefix, xnm, xqm, options);
  if (examRes.queryWarning) warnings.push(examRes.queryWarning);
  const exams = parseZfExamResponse(examRes.data);

  const gradeRes = await fetchJwGradesJson(session.jwBaseUrl, prefix, options);
  if (gradeRes.queryWarning) warnings.push(gradeRes.queryWarning);
  const baseGrades = parseZfGradesResponse(gradeRes.data);

  // Best-effort parallel pull of Grade Sub-scores, Graduation Curriculum Audit, and Today's Empty Room Snapshot
  // Stop sibling requests immediately if any optional endpoint reports a lockout.
  const batch = createBoundedSyncController(options.signal);
  const batchOptions = { ...options, signal: batch.controller.signal };
  const [grades, graduationAudit, emptyClassroomSnapshot] = await Promise.all([
    fetchJwGradeSubScoresBatch(session.jwBaseUrl, prefix, baseGrades, batchOptions).catch(
      (error) => {
        rethrowSyncInterruption(error, batchOptions.signal);
        return baseGrades;
      }
    ),
    fetchJwGraduationAudit(session.jwBaseUrl, prefix, baseGrades, batchOptions).catch((error) => {
      rethrowSyncInterruption(error, batchOptions.signal);
      return buildLocalEstimatedGraduationAudit(baseGrades);
    }),
    fetchJwEmptyClassrooms(
      session.jwBaseUrl,
      prefix,
      {
        xnm,
        xqm,
        campusId: parsedSchedule.campusId || '',
        buildingId: '',
        roomTypeId: '',
        week: computeClampedTeachingWeek(xnm, xqm),
        dayOfWeek: getTodayDayOfWeek(),
        sections: guessCurrentSectionBlock(),
      },
      { ...batchOptions, timeoutMs: 8_000 }
    ).catch((error) => {
      rethrowSyncInterruption(error, batchOptions.signal);
      return undefined;
    }),
  ]).finally(() => {
    batch.controller.abort();
    batch.cleanup();
  });
  if (options.signal?.aborted) throw createAbortError('已取消本次同步操作');

  const detailCount = grades.filter((g) => g.subScores && g.subScores.length > 0).length;
  log(
    `7. 考试与成绩拉取完成：考试 ${exams.length} 场、成绩 ${grades.length} 门${
      detailCount > 0 ? `（含 ${detailCount} 门分项明细）` : ''
    }${graduationAudit.source === 'official_zf_curriculum' ? '、已同步培养方案学分进度' : ''}`
  );

  return {
    prefix,
    courses: parsedSchedule.courses,
    exams,
    examQueryFailed: Boolean(examRes.queryWarning),
    grades,
    syncedPeriods: syncedPeriods.length >= 8 ? syncedPeriods : undefined,
    detectedCampus: parsedSchedule.campusName,
    graduationAudit,
    emptyClassroomSnapshot:
      emptyClassroomSnapshot && emptyClassroomSnapshot.rooms.length > 0
        ? emptyClassroomSnapshot
        : undefined,
    termLabel: parsedSchedule.termLabel || termLabel,
    academicYear: xnm,
    semesterCode: xqm,
    warnings,
  };
}
