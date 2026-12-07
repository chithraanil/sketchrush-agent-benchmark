import crypto from 'node:crypto';

export const HOST_COOKIE_NAME = 'sr_host';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
export const LOGIN_MAX_ATTEMPTS = 10;

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Timing-safe passcode comparison using SHA-256 digests.
 * If expected is unset/empty, always returns false.
 */
export function verifyPasscode(candidate, expected) {
  if (typeof expected !== 'string' || expected.length === 0) return false;
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const a = sha256(candidate);
  const b = sha256(expected);
  return crypto.timingSafeEqual(a, b);
}

/**
 * Parses a Cookie header string into a plain key->value object.
 */
export function parseCookies(cookieHeader) {
  const result = Object.create(null);
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return result;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    const rawVal = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function buildHostCookie(token, { secure = false } = {}) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${HOST_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearHostCookie({ secure = false } = {}) {
  const parts = [
    `${HOST_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function createAuth({ passcode, clock } = {}) {
  const nowFn = clock?.now ? () => clock.now() : () => Date.now();
  const configuredPasscode = typeof passcode === 'string' ? passcode : '';
  if (!configuredPasscode) {
    console.warn('[sketchrush] SKETCH_HOST_PASSCODE is unset or empty; all host logins will fail.');
  }

  /** @type {Map<string, { token: string, createdAt: number, expiresAt: number }>} */
  const sessions = new Map();
  /** @type {Map<string, number[]>} */
  const loginAttempts = new Map();

  function pruneSessions(now) {
    for (const [token, session] of sessions.entries()) {
      if (session.expiresAt <= now) {
        sessions.delete(token);
      }
    }
  }

  function checkLoginRateLimit(ip) {
    const key = typeof ip === 'string' && ip.length > 0 ? ip : 'unknown';
    const now = nowFn();
    const cutoff = now - LOGIN_WINDOW_MS;
    const existing = loginAttempts.get(key) || [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length >= LOGIN_MAX_ATTEMPTS) {
      loginAttempts.set(key, recent);
      return false;
    }
    recent.push(now);
    loginAttempts.set(key, recent);
    // Avoid unbounded map growth if many IPs connect over time
    if (loginAttempts.size > 5000) {
      for (const [k, list] of loginAttempts.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          loginAttempts.delete(k);
        }
      }
    }
    return true;
  }

  function verify(candidate) {
    return verifyPasscode(candidate, configuredPasscode);
  }

  function createSession() {
    const now = nowFn();
    if (sessions.size > 1000) {
      pruneSessions(now);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const session = {
      token,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    sessions.set(token, session);
    return session;
  }

  function getSession(token) {
    if (typeof token !== 'string' || token.length === 0) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= nowFn()) {
      sessions.delete(token);
      return null;
    }
    return session;
  }

  function deleteSession(token) {
    if (typeof token !== 'string' || token.length === 0) return;
    sessions.delete(token);
  }

  function getSessionFromCookieHeader(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const token = cookies[HOST_COOKIE_NAME];
    return getSession(token);
  }

  return {
    verify,
    checkLoginRateLimit,
    createSession,
    getSession,
    deleteSession,
    getSessionFromCookieHeader,
  };
}
