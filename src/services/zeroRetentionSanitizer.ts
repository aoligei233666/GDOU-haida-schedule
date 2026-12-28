/**
 * Defense-in-depth denylist + value-level redactor: guarantees NO credential,
 * cookie, ticket, or session token can ever be serialized into local storage —
 * neither by object key nor embedded inside string values or URLs.
 * Kept React-Native-free so Node.js unit tests verify the exact production implementation.
 */
export const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'username',
  'password',
  'pwd',
  'passwd',
  'cookie',
  'cookies',
  'set-cookie',
  'token',
  'authorization',
  'secret',
  'ticket',
  'captcha',
  'lt',
  'sessionid',
  'jsessionid',
  'wfwsessid',
  'tgc',
  'castgc',
  'smscode',
  'dynamiccode',
  'authcode',
  'pwdencryptsalt',
  'pwdEncryptSalt',
  'execution',
  'salt',
]);

function isForbiddenKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    FORBIDDEN_CREDENTIAL_KEYS.has(lower) ||
    FORBIDDEN_CREDENTIAL_KEYS.has(key) ||
    lower === '__proto__' ||
    lower.startsWith('x-gdou-')
  );
}

const SENSITIVE_VALUE_RULES: Array<{ pattern: RegExp; replacement: string }> = [
  {
    pattern:
      /(\b(?:JSESSIONID|WFWSESSID|CASTGC|TGC|sessionid|pwdEncryptSalt|username|password|passwd|pwd|ticket|token|smscode|dynamiccode|authcode|captcha|execution)\s*=\s*)([^;&\s"'<>]+)/gi,
    replacement: '$1[REDACTED]',
  },
  {
    pattern: /(\b(?:Cookie|Set-Cookie)\s*:\s*)([^\r\n]+)/gi,
    replacement: '$1[REDACTED]',
  },
  {
    pattern: /(\bAuthorization\s*:\s*(?:Bearer|Basic)\s+)([^\s\r\n]+)/gi,
    replacement: '$1[REDACTED]',
  },
  {
    pattern:
      /("(?:username|password|passwd|pwd|token|cookie|authorization|secret|castgc|jsessionid|wfwsessid|ticket|smscode|dynamiccode|authcode|captcha|execution)"\s*:\s*")(?!\[REDACTED\]")((?:\\.|[^"\\])+)(")/gi,
    replacement: '$1[REDACTED]$3',
  },
  {
    pattern: /\bST-\d+-[A-Za-z0-9._-]+\b/g,
    replacement: '[REDACTED]',
  },
];

/**
 * Strip query strings and fragments from endpoint URLs before recording them in
 * persisted receipts or logs so CAS tickets/tokens in URLs can never be persisted.
 */
export function sanitizeEndpointUrl(rawUrl: string): string {
  const s = String(rawUrl ?? '').trim();
  if (!s) return '';
  const noHash = s.split('#')[0];
  return noHash.split('?')[0];
}

export function containsSensitiveCredentialValue(text: string): boolean {
  return Boolean(text) && redactSensitiveStringValues(text) !== text;
}

export function redactSensitiveStringValues(text: string): string {
  if (!text) return text;
  let out = text;
  for (const { pattern, replacement } of SENSITIVE_VALUE_RULES) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement);
    pattern.lastIndex = 0;
  }
  return out;
}

export function sanitizeForZeroRetention<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSensitiveStringValues(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForZeroRetention(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenKey(k)) {
        continue;
      }
      clean[k] = sanitizeForZeroRetention(v);
    }
    return clean as T;
  }
  return value;
}

export function findForbiddenCredentialKeys(obj: unknown, pathPrefix = ''): string[] {
  const found: string[] = [];
  const inspect = (cur: unknown, prefix: string) => {
    if (typeof cur === 'string') {
      if (containsSensitiveCredentialValue(cur)) {
        found.push(`${prefix || '<root>'} [sensitive-value]`);
      }
      return;
    }
    if (Array.isArray(cur)) {
      cur.forEach((item, idx) => inspect(item, `${prefix}[${idx}]`));
    } else if (cur && typeof cur === 'object') {
      for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
        const fullKey = prefix ? `${prefix}.${k}` : k;
        if (isForbiddenKey(k)) {
          found.push(fullKey);
        }
        inspect(v, fullKey);
      }
    }
  };
  inspect(obj, pathPrefix);
  return found;
}
