import { fetchWithTimeout } from './auth/httpClient';
export const GITHUB_RELEASES_PAGE_URL =
  'https://github.com/aoligei233666/GDOU-haida-schedule/releases/';
export const GITHUB_LATEST_RELEASE_API_URL =
  'https://api.github.com/repos/aoligei233666/GDOU-haida-schedule/releases/latest';
export const GITHUB_RELEASES_LIST_API_URL =
  'https://api.github.com/repos/aoligei233666/GDOU-haida-schedule/releases?per_page=5';
export const IOS_ALTSTORE_SOURCE_URL =
  'https://raw.githubusercontent.com/aoligei233666/GDOU-haida-schedule/main/altstore-source.json';
export const FEATHER_ADD_SOURCE_URL = `feather://source/${IOS_ALTSTORE_SOURCE_URL}`;
export const SIDESTORE_ADD_SOURCE_URL = `sidestore://source?url=${encodeURIComponent(
  IOS_ALTSTORE_SOURCE_URL
)}`;

export function buildSideStoreDirectInstallUrl(ipaUrl: string): string {
  return `sidestore://install?url=${encodeURIComponent(ipaUrl)}`;
}

export function buildAltStoreDirectInstallUrl(ipaUrl: string): string {
  return `altstore://install?url=${encodeURIComponent(ipaUrl)}`;
}

export function buildTrollStoreDirectInstallUrl(ipaUrl: string): string {
  return `apple-magnifier://install?url=${encodeURIComponent(ipaUrl)}`;
}

export function buildLiveContainerDirectInstallUrl(ipaUrl: string): string {
  return `livecontainer://install?url=${encodeURIComponent(ipaUrl)}`;
}

export const CAMPUS_GITHUB_MIRROR_PREFIXES: readonly string[] = [
  'https://gh-proxy.com/',
  'https://ghfast.top/',
  'https://mirror.ghproxy.com/',
];

export function buildCampusMirrorDownloadUrls(githubUrl: string): string[] {
  const clean = String(githubUrl ?? '').trim();
  if (!clean) return [];
  return CAMPUS_GITHUB_MIRROR_PREFIXES.map((prefix) => `${prefix}${clean}`);
}

export const CURRENT_VERSION_HIGHLIGHTS: string[] = [
  '本地课表读取失败时暂停保存，可重新读取，防止空记录覆盖原数据。',
  '备份恢复前校验课程、考试、成绩和归档，写入成功后才提示完成。换机恢复后需重新设置闹钟和作业提醒。',
  '考试查询失败时保留该学期的原有考试，异常课表响应不再覆盖本地课程。',
  '改进同步超时和取消处理，遇到账号锁定提示停止重试，按实际回执显示注销与清理结果。',
];

export function getPlatformVersionHighlights(platformOs: string): string[] {
  if (platformOs === 'android') {
    return [...CURRENT_VERSION_HIGHLIGHTS, '沿用 v2.0.4 的 APK 签名，使用相同签名的旧版可覆盖安装。'];
  }
  if (platformOs === 'ios') {
    return [...CURRENT_VERSION_HIGHLIGHTS, '侧载 IPA 需要使用 AltStore、SideStore 等工具重新签名。'];
  }
  return CURRENT_VERSION_HIGHLIGHTS;
}

const UPDATE_CHECK_TIMEOUT_MS = 12_000;

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleasePayload {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseTitle: string;
  releaseNotes: string;
  conciseHighlights: string[];
  publishedAt: string | null;
  releaseUrl: string;
  downloadUrl: string;
  assetName: string | null;
  assetSizeBytes: number | null;
  otaDownloadUrl: string | null;
  otaAssetName: string | null;
  otaSizeBytes: number | null;
  otaManifestUrl: string | null;
  statusNote?: string;
}

/**
 * Strictly validate that any external release/download link belongs to official GitHub HTTPS origins
 * (and for `github.com`, strictly under the official `aoligei233666/GDOU-haida-schedule` repository).
 */
export function isTrustedGithubReleaseUrl(rawUrl?: string | null): boolean {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com') {
      return parsed.pathname.toLowerCase().startsWith('/aoligei233666/gdou-haida-schedule/');
    }
    return (
      host === 'objects.githubusercontent.com' ||
      host === 'release-assets.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

export function normalizeVersionTag(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^[vV]+/, '')
    .trim();
}

/**
 * Semver comparator returning 1 if a > b, -1 if a < b, 0 if equal.
 * Strips `+build` metadata, splits prerelease at the first `-`, and compares
 * dot-separated numeric prerelease identifiers numerically (e.g. `beta.10 > beta.2`).
 */
export function compareSemver(aRaw: string, bRaw: string): number {
  const parse = (input: string) => {
    const cleaned = normalizeVersionTag(input);
    const withoutBuild = cleaned.split('+', 1)[0];
    const dashIdx = withoutBuild.indexOf('-');
    const core = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
    const pre = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';
    const parts = core
      .split('.')
      .map((n) => parseInt(n.replace(/[^\d]/g, ''), 10))
      .map((n) => (Number.isFinite(n) ? n : 0));
    while (parts.length < 3) parts.push(0);
    return { parts, pre };
  };

  const a = parse(aRaw);
  const b = parse(bRaw);
  const len = Math.max(a.parts.length, b.parts.length);
  for (let i = 0; i < len; i++) {
    const av = a.parts[i] ?? 0;
    const bv = b.parts[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }

  if (!a.pre && !b.pre) return 0;
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;

  const aIds = a.pre.split('.');
  const bIds = b.pre.split('.');
  const preLen = Math.max(aIds.length, bIds.length);
  for (let i = 0; i < preLen; i++) {
    if (i >= aIds.length) return -1;
    if (i >= bIds.length) return 1;
    const ai = aIds[i];
    const bi = bIds[i];
    if (ai === bi) continue;
    const aIsNum = /^\d+$/.test(ai);
    const bIsNum = /^\d+$/.test(bi);
    if (aIsNum && bIsNum) {
      const av = Number(ai);
      const bv = Number(bi);
      if (av !== bv) return av > bv ? 1 : -1;
      continue;
    }
    if (aIsNum && !bIsNum) return -1;
    if (!aIsNum && bIsNum) return 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

/**
 * Extract up to `maxItems` clean, human-readable bullet highlights from raw GitHub Release Markdown,
 * stopping before installation guides or SHA-256 checksum tables.
 */
export function summarizeReleaseHighlights(rawBody: string, maxItems = 6): string[] {
  const text = String(rawBody ?? '').trim();
  if (!text) return [];

  const lines = text.split(/\r?\n/);
  const items: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Stop when reaching installation tutorials or SHA-256 verification tables
    if (
      /^#{1,4}\s*.*(安装指南|校验|SHA-256|下载说明|Sideloadly)/i.test(trimmed) ||
      trimmed.startsWith('| 文件')
    ) {
      break;
    }

    // Skip markdown horizontal rules, quotes, code fences, or top titles
    if (
      /^---+$/.test(trimmed) ||
      trimmed.startsWith('```') ||
      trimmed.startsWith('>') ||
      trimmed.startsWith('|') ||
      /^#{1,2}\s/.test(trimmed)
    ) {
      continue;
    }

    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
    const heading3Match = trimmed.match(/^###\s+(?:\d+\.\s*)?(.+)$/);
    const candidate = bulletMatch ? bulletMatch[1] : heading3Match ? heading3Match[1] : '';
    if (!candidate) continue;

    const cleaned = candidate
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();

    if (cleaned.length >= 4 && !items.includes(cleaned)) {
      items.push(cleaned.length > 96 ? `${cleaned.slice(0, 95)}…` : cleaned);
      if (items.length >= maxItems) break;
    }
  }

  if (items.length === 0) {
    const fallback = text
      .replace(/[#>*`]/g, '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4)
      .slice(0, 3);
    return fallback;
  }

  return items;
}

/**
 * Pick the best platform-specific binary installer asset from a GitHub Release.
 * - Android: prefers signed `.apk` over `-unsigned.apk`.
 * - iOS: prefers `.ipa`.
 */
export function selectPlatformReleaseAsset(
  assets: GitHubReleaseAsset[] | undefined,
  platformOs: string
): GitHubReleaseAsset | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const trusted = assets.filter(
    (a) => a && typeof a.name === 'string' && isTrustedGithubReleaseUrl(a.browser_download_url)
  );
  if (trusted.length === 0) return null;

  if (platformOs === 'android') {
    const apks = trusted.filter((a) => a.name.toLowerCase().endsWith('.apk'));
    if (apks.length === 0) return null;
    const signed = apks.find((a) => !a.name.toLowerCase().includes('unsigned'));
    return signed ?? apks[0];
  }

  if (platformOs === 'ios') {
    const ipas = trusted.filter((a) => a.name.toLowerCase().endsWith('.ipa'));
    return ipas[0] ?? null;
  }

  return null;
}

/**
 * Pick the platform-specific OTA JS bundle asset (`*-ios-ota.jsbundle` / `*-android-ota.jsbundle`)
 * and optional `*-ota-manifest.json` from a GitHub Release.
 */
export function selectPlatformOtaAssets(
  assets: GitHubReleaseAsset[] | undefined,
  platformOs: string
): {
  bundleAsset: GitHubReleaseAsset | null;
  manifestAsset: GitHubReleaseAsset | null;
} {
  if (!Array.isArray(assets) || assets.length === 0) {
    return { bundleAsset: null, manifestAsset: null };
  }
  const trusted = assets.filter(
    (a) => a && typeof a.name === 'string' && isTrustedGithubReleaseUrl(a.browser_download_url)
  );
  const manifestAsset =
    trusted.find((a) => a.name.toLowerCase().endsWith('ota-manifest.json')) ?? null;

  if (platformOs === 'ios') {
    const bundleAsset =
      trusted.find((a) => a.name.toLowerCase().endsWith('-ios-ota.jsbundle')) ?? null;
    return { bundleAsset, manifestAsset };
  }
  if (platformOs === 'android') {
    const bundleAsset =
      trusted.find((a) => a.name.toLowerCase().endsWith('-android-ota.jsbundle')) ?? null;
    return { bundleAsset, manifestAsset };
  }
  return { bundleAsset: null, manifestAsset: null };
}

export function formatBytesCompact(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchGithubJson(
  url: string,
  currentVersion: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ ok: boolean; status: number; data: unknown }> {
  return fetchWithTimeout(
    url,
    {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `haida-schedule-app/${currentVersion}`,
      },
    },
    { signal: options.signal, timeoutMs: options.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS },
    async (response) => ({
      ok: response.ok,
      status: response.status,
      data: response.ok ? await response.json() : null,
    })
  );
}

/**
 * Fallback update check via `raw.githubusercontent.com/.../altstore-source.json`
 * when campus NAT IP hits GitHub API's 60 req/hr unauthenticated rate limit (HTTP 403/429).
 */
async function fallbackCheckViaAltStoreSource(
  currentVersion: string,
  platformOs: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<UpdateCheckResult | null> {
  const candidates = [IOS_ALTSTORE_SOURCE_URL, ...buildCampusMirrorDownloadUrls(IOS_ALTSTORE_SOURCE_URL)];
  let resp: Awaited<ReturnType<typeof fetchGithubJson>> | null = null;
  for (const url of candidates) {
    if (options.signal?.aborted) {
      const abortErr = new Error('已取消检查更新');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    try {
      const attempt = await fetchGithubJson(url, currentVersion, {
        ...options,
        timeoutMs: Math.min(options.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS, 7_000),
      });
      if (attempt.ok) {
        resp = attempt;
        break;
      }
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      // Try next mirror candidate
    }
  }
  if (!resp) return null;
  try {
    const data = resp.data as {
      apps?: Array<{
        version?: string;
        versionDate?: string;
        versionDescription?: string;
        downloadURL?: string;
        size?: number;
      }>;
    };
    const app = data.apps?.[0];
    if (!app || !app.version) return null;

    const latestVersion = normalizeVersionTag(app.version);
    const normalizedCurrent = normalizeVersionTag(currentVersion);
    const hasUpdate = compareSemver(latestVersion, normalizedCurrent) > 0;
    const tag = `v${latestVersion}`;
    const baseReleaseDownload = `https://github.com/aoligei233666/GDOU-haida-schedule/releases/download/${tag}`;
    const releaseUrl = `https://github.com/aoligei233666/GDOU-haida-schedule/releases/tag/${tag}`;

    const ipaName = `haida-schedule-${tag}-ios-unsigned.ipa`;
    const apkName = `haida-schedule-${tag}-android.apk`;
    const otaName =
      platformOs === 'ios'
        ? `haida-schedule-${tag}-ios-ota.jsbundle`
        : platformOs === 'android'
          ? `haida-schedule-${tag}-android-ota.jsbundle`
          : null;

    const downloadUrl =
      platformOs === 'ios' && isTrustedGithubReleaseUrl(app.downloadURL)
        ? String(app.downloadURL)
        : platformOs === 'android'
          ? `${baseReleaseDownload}/${apkName}`
          : `${baseReleaseDownload}/${ipaName}`;

    const notes = String(app.versionDescription ?? '').trim();

    return {
      currentVersion: normalizedCurrent,
      latestVersion,
      hasUpdate,
      releaseTitle: `海大课表 ${tag}`,
      releaseNotes: notes,
      conciseHighlights: summarizeReleaseHighlights(notes),
      publishedAt: app.versionDate ?? null,
      releaseUrl,
      downloadUrl,
      assetName: platformOs === 'ios' ? ipaName : platformOs === 'android' ? apkName : null,
      assetSizeBytes: platformOs === 'ios' && typeof app.size === 'number' ? app.size : null,
      otaDownloadUrl: otaName ? `${baseReleaseDownload}/${otaName}` : null,
      otaAssetName: otaName,
      otaSizeBytes: null,
      otaManifestUrl: `${baseReleaseDownload}/haida-schedule-${tag}-ota-manifest.json`,
      statusNote: '已通过 GitHub 镜像源通道完成版本检测',
    };
  } catch {
    return null;
  }
}

/**
 * Query GitHub Releases for `aoligei233666/GDOU-haida-schedule` and compare with `currentVersion`.
 * Never sends cookies or user credentials (`credentials: 'omit'`).
 */
export async function checkForAppUpdate(
  currentVersion: string,
  platformOs: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<UpdateCheckResult> {
  let release: GitHubReleasePayload | null = null;

  let latestResp: Awaited<ReturnType<typeof fetchGithubJson>>;
  try {
    latestResp = await fetchGithubJson(GITHUB_LATEST_RELEASE_API_URL, currentVersion, options);
  } catch (networkErr) {
    if (options.signal?.aborted || (networkErr instanceof Error && networkErr.name === 'AbortError')) {
      throw networkErr;
    }
    // On campus NAT/firewall timeout, try AltStore source + campus mirrors before surfacing error
    const fallback = await fallbackCheckViaAltStoreSource(currentVersion, platformOs, options);
    if (fallback) {
      return fallback;
    }
    throw networkErr;
  }

  if (latestResp.ok) {
    release = latestResp.data as GitHubReleasePayload;
  } else if (latestResp.status === 404) {
    const listResp = await fetchGithubJson(GITHUB_RELEASES_LIST_API_URL, currentVersion, options);
    if (listResp.ok) {
      const list = listResp.data as GitHubReleasePayload[];
      const firstValid = Array.isArray(list) ? list.find((r) => r && !r.draft && !r.prerelease) : undefined;
      if (firstValid) {
        release = firstValid;
      }
    }
    if (!release) {
      return {
        currentVersion: normalizeVersionTag(currentVersion),
        latestVersion: normalizeVersionTag(currentVersion),
        hasUpdate: false,
        releaseTitle: '暂未发布正式 Release',
        releaseNotes: '',
        conciseHighlights: [],
        publishedAt: null,
        releaseUrl: GITHUB_RELEASES_PAGE_URL,
        downloadUrl: GITHUB_RELEASES_PAGE_URL,
        assetName: null,
        assetSizeBytes: null,
        otaDownloadUrl: null,
        otaAssetName: null,
        otaSizeBytes: null,
        otaManifestUrl: null,
        statusNote: 'GitHub Releases 暂无已发布版本，可直接前往 Releases 页面查看',
      };
    }
  } else if (latestResp.status === 403 || latestResp.status === 429) {
    const fallback = await fallbackCheckViaAltStoreSource(currentVersion, platformOs, options);
    if (fallback) {
      return fallback;
    }
    throw new Error('GitHub API 请求频率受限，请直接点击下方「前往 GitHub Releases 页面」下载更新');
  } else {
    throw new Error(`检查更新失败 (HTTP ${latestResp.status})，请稍后重试或直接打开 Releases 页面`);
  }

  const latestVersion = normalizeVersionTag(release.tag_name || release.name || currentVersion);
  const normalizedCurrent = normalizeVersionTag(currentVersion);
  const hasUpdate = compareSemver(latestVersion, normalizedCurrent) > 0;
  const releaseUrl = isTrustedGithubReleaseUrl(release.html_url)
    ? String(release.html_url)
    : GITHUB_RELEASES_PAGE_URL;
  const asset = selectPlatformReleaseAsset(release.assets, platformOs);
  const { bundleAsset, manifestAsset } = selectPlatformOtaAssets(release.assets, platformOs);
  const downloadUrl = asset ? asset.browser_download_url : releaseUrl;
  const rawNotes = String(release.body ?? '').trim();

  return {
    currentVersion: normalizedCurrent,
    latestVersion,
    hasUpdate,
    releaseTitle: (release.name || release.tag_name || `v${latestVersion}`).trim(),
    releaseNotes: rawNotes,
    conciseHighlights: summarizeReleaseHighlights(rawNotes),
    publishedAt: release.published_at ?? null,
    releaseUrl,
    downloadUrl,
    assetName: asset?.name ?? null,
    assetSizeBytes: typeof asset?.size === 'number' ? asset.size : null,
    otaDownloadUrl: bundleAsset ? bundleAsset.browser_download_url : null,
    otaAssetName: bundleAsset?.name ?? null,
    otaSizeBytes: typeof bundleAsset?.size === 'number' ? bundleAsset.size : null,
    otaManifestUrl: manifestAsset ? manifestAsset.browser_download_url : null,
  };
}
