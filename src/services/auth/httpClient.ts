import {
  extractSafeHostname,
  GDOU_JW_SSO_SERVICE,
} from '../../constants/gdouEndpoints';
import {
  AuthRequestOptions,
  DEFAULT_REQUEST_TIMEOUT_MS,
  OVERALL_SYNC_TIMEOUT_MS,
  OVERALL_TIMEOUT_REASON,
} from './types';

function isRunningInExpoGoRuntime(): boolean {
  try {
    const expoGlobal = (
      globalThis as {
        expo?: {
          modules?: {
            ExpoGo?: unknown;
            ExponentConstants?: {
              appOwnership?: string | null;
              executionEnvironment?: string | null;
            };
          };
        };
      }
    ).expo;
    if (expoGlobal?.modules?.ExpoGo != null) {
      return true;
    }
    const constants = expoGlobal?.modules?.ExponentConstants;
    if (
      constants &&
      (constants.appOwnership === 'expo' || constants.executionEnvironment === 'storeClient')
    ) {
      return true;
    }
  } catch {
    // Non-Expo or restricted runtime
  }
  return false;
}

/**
 * Detect whether code is running inside our standalone native React Native runtime (Android/iOS),
 * where our native OkHttp / URLProtocol interceptor is guaranteed to strip `X-Gdou-*`
 * internal control headers before any bytes hit the wire.
 * Returns `false` in Node.js tests, Web, and Expo Go (where custom native interceptors are absent).
 */
export function isNativeMobileRuntime(): boolean {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.product !== 'string' ||
    navigator.product !== 'ReactNative'
  ) {
    return false;
  }
  if (isRunningInExpoGoRuntime()) {
    return false;
  }
  return true;
}

export function stripInternalControlHeaders(headers?: HeadersInit): HeadersInit | undefined {
  if (!headers) return headers;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const clean = new Headers();
    headers.forEach((value, key) => {
      if (!key.toLowerCase().startsWith('x-gdou-')) {
        clean.append(key, value);
      }
    });
    return clean;
  }
  if (Array.isArray(headers)) {
    return headers.filter(([key]) => !String(key).toLowerCase().startsWith('x-gdou-'));
  }
  const cleanObj: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!key.toLowerCase().startsWith('x-gdou-')) {
      cleanObj[key] = value;
    }
  }
  return cleanObj;
}

export function buildHeadersWithOptionalNativeControl(
  base: Record<string, string>,
  controlHeader?:
    | 'X-Gdou-Reset-Cookies-Before'
    | 'X-Gdou-Clear-Cookies-After'
    | 'X-Gdou-Direct-Probe'
): Record<string, string> {
  if (controlHeader && isNativeMobileRuntime()) {
    return { ...base, [controlHeader]: '1' };
  }
  return base;
}

export async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) throw createAbortError('已取消本次同步操作');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError('已取消本次同步操作'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Legacy compatibility no-op: plaintext passwords are NEVER retained in any module-level global.
 */
export function clearPendingMfaSecret(): void {
  // Intentionally empty: zero module-level credential storage exists.
}

export const ACCOUNT_LOCK_PATTERN = /冻结|锁定|已被锁|密码错误次数过多|账号异常|account\s*locked|temporarily\s*locked/i;

export function isAccountLockedMessage(text: string): boolean {
  const s = String(text ?? '');
  return ACCOUNT_LOCK_PATTERN.test(s);
}

export function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Unified bounded-timeout + cancellable fetch wrapper.
 * Every outbound HTTP request in gdouAuth passes through this guard so no request can hang indefinitely.
 */
export function fetchWithTimeout(
  url: string, init?: RequestInit, options?: AuthRequestOptions
): Promise<Response>;
export function fetchWithTimeout<T>(
  url: string, init: RequestInit, options: AuthRequestOptions, consume: (response: Response) => Promise<T>
): Promise<T>;
export async function fetchWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  options: AuthRequestOptions = {},
  consume?: (response: Response) => Promise<T>
): Promise<Response | T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const signals = new Set<AbortSignal>();
  if (init.signal) signals.add(init.signal);
  if (options.signal) signals.add(options.signal);
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => {
    const aborted = Array.from(signals).find((signal) => signal.aborted);
    controller.abort(aborted?.reason);
  };
  // Some transports do not settle a pending fetch or body reader on abort.
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(createAbortError('请求已取消')), {
      once: true,
    });
  });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    for (const signal of signals) {
      if (signal.aborted) {
        onExternalAbort();
        return await cancelled;
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const safeHeaders = isNativeMobileRuntime()
      ? init.headers
      : stripInternalControlHeaders(init.headers);
    const request = fetch(url, {
      ...init,
      headers: safeHeaders,
      signal: controller.signal,
    });
    const response = await Promise.race([request, cancelled]);
    return consume ? await Promise.race([consume(response), cancelled]) : response;
  } catch (err) {
    if (timedOut) {
      const secs = Math.max(1, Math.round(timeoutMs / 1000));
      const host = extractSafeHostname(url);
      if (host === 'jw.gdou.edu.cn') {
        throw new Error(
          `请求超时（连接 jw.gdou.edu.cn 超过 ${secs} 秒）：校园网直连不可达，请切换上方「校外微门户」通道重试`
        );
      }
      if (host && !host.endsWith('.gdou.edu.cn')) {
        throw new Error(`请求超时（连接 ${host} 超过 ${secs} 秒）`);
      }
      if (host) {
        throw new Error(
          `请求超时（连接 ${host} 超过 ${secs} 秒），请检查网络连接（若开启 VPN/代理 请先关闭）或切换「官网无痕网页」`
        );
      }
      throw new Error(`请求超时（${secs} 秒），请检查网络连接或切换「官网无痕网页」`);
    }
    const externalSignal = Array.from(signals).find((signal) => signal.aborted);
    if (externalSignal) {
      if (externalSignal.reason === OVERALL_TIMEOUT_REASON) {
        throw new Error(
          `整体同步超时（${Math.round(OVERALL_SYNC_TIMEOUT_MS / 1000)} 秒），请检查网络连接（若开启代理/VPN 请先关闭）或切换「官网无痕网页」`
        );
      }
      throw createAbortError('已取消本次同步操作');
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw createAbortError('已取消本次同步操作');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    for (const signal of signals) signal.removeEventListener('abort', onExternalAbort);
  }
}

export function createBoundedSyncController(externalSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }
  const overallTimer = setTimeout(
    () => controller.abort(OVERALL_TIMEOUT_REASON),
    OVERALL_SYNC_TIMEOUT_MS
  );
  return {
    controller,
    cleanup: () => {
      clearTimeout(overallTimer);
      externalSignal?.removeEventListener('abort', onAbort);
    },
  };
}

export function extractHiddenInput(html: string, idOrName: string): string {
  const tagRegex = new RegExp(`<input[^>]*\\s(?:id|name)=["']${idOrName}["'][^>]*>`, 'gi');
  const matches = html.match(tagRegex);
  if (!matches) return '';
  for (let i = matches.length - 1; i >= 0; i--) {
    const valMatch = matches[i].match(/(?:^|\s)\bvalue\s*=\s*["']([^"']*)["']/i);
    if (valMatch && valMatch[1]) {
      return valMatch[1];
    }
  }
  return '';
}

export function extractServiceUrl(html: string): string {
  const m = html.match(/var\s+service\s*=\s*\[\s*["']([^"']+)["']\s*\]/);
  if (m && m[1]) {
    return m[1].replace(/\\\//g, '/');
  }
  return GDOU_JW_SSO_SERVICE;
}

export function extractAuthError(html: string): string {
  const patterns = [
    /id=["']showErrorTip["'][^>]*>([\s\S]*?)<\/div>/gi,
    /id=["']showErrorTip["'][^>]*>([\s\S]*?)<\/span>/gi,
    /id=["']formErrorTip2?["'][^>]*>([\s\S]*?)<\/div>/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const clean = (m[1] || '').replace(/<[^>]+>/g, '').trim();
      if (clean) return clean;
    }
  }
  return '';
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    result += chars[(triple >> 18) & 63];
    result += chars[(triple >> 12) & 63];
    result += i + 1 < bytes.length ? chars[(triple >> 6) & 63] : '=';
    result += i + 2 < bytes.length ? chars[triple & 63] : '=';
  }
  return result;
}

export function encodeFormBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export function parseSelectedOption(html: string, selectId: string): string | null {
  const selectRegex = new RegExp(
    `<select[^>]+id=["']${selectId}["'][^>]*>([\\s\\S]*?)<\\/select>`,
    'i'
  );
  const m = html.match(selectRegex);
  if (!m) return null;
  const optMatch = m[1].match(
    /<option[^>]+selected[^>]*value=["']([^"']*)["']|<option[^>]+value=["']([^"']*)["'][^>]*selected/i
  );
  if (optMatch) {
    return (optMatch[1] || optMatch[2] || '').trim() || null;
  }
  return null;
}
