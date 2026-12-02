// -----------------------------------------------------------------------------
// Email + password login to the SiL Lausanne portal, and the session that
// re-logs in when the portal session expires.
//
// The portal sits behind an F5 APM gateway in front of the city's IAM
// ("iam-ui-fusion"). The browser flow, replayed here with plain `fetch` and a
// small cookie jar (no runtime dependency):
//
//   1. GET  /eb2sil-ui/...               -> 302 /my.policy (F5 session cookies)
//      /my.policy serves a self-submitting form pointing at the IAM login page
//   2. POST /iam-ui-fusion/login.html?goto=...   (what that form submits)
//   3. POST /iam-ui-fusion/frag/login/confirm    email + pwd + goto
//      -> 202 {"redirect-to": ".../iam-ui-fusion/cgu/check?goto=..."}
//   4. GET  /iam-ui-fusion/cgu/check?goto=...
//      -> an `auto_login` form carrying a one-time token for F5
//   5. POST /my.policy with that form -> 302 chain: the F5 session is logged in
//   6. GET  /eb2sil-ui/legit-iam-rp/activate/<contract>: selects the SiL
//      contract (an account may hold several) the data requests then read.
//
// SECURITY: the password, the one-time token and the cookies are secrets.
// Nothing here logs them, nor any request body; they are never written to
// disk (the session lives in memory only; a restart costs one login).
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import {
  fetchDaily,
  fetchQuarterHours,
  SilAuthError,
  SilCredentialsError,
  SIL_BASE,
  USER_AGENT,
} from './sil.js';

const logger = createLogger({ name: 'auth' });

// Any F5-protected path starts a session; this one is the data endpoint itself.
const ENTRY_URL = `${SIL_BASE}/eb2sil-ui/diamond-smart-data/load`;
const DEFAULT_LOGIN_PAGE = `${SIL_BASE}/iam-ui-fusion/login.html?goto=/hors-arbo/-my-home`;
const CONFIRM_URL = `${SIL_BASE}/iam-ui-fusion/frag/login/confirm`;
const PROFILES_URL = `${SIL_BASE}/legitimation/legit-iam-rp/profiles`;
const ACTIVATE_PATH = '/eb2sil-ui/legit-iam-rp/activate/';
const MAX_REDIRECTS = 10;

/**
 * Minimal cookie jar for a single host (www.lausanne.ch): name -> value.
 * Domain/path attributes are ignored, every cookie goes back on every request.
 */
export class CookieJar {
  #cookies = new Map();

  /** Store the Set-Cookie headers of a response (deletions included). */
  store(headers) {
    for (const line of headers.getSetCookie?.() ?? []) {
      const [pair, ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) {
        continue;
      }
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attributes.some((attr) => {
        const [key, val = ''] = attr.split('=').map((s) => s.trim());
        if (/^max-age$/i.test(key)) {
          return Number(val) <= 0;
        }
        if (/^expires$/i.test(key)) {
          const when = Date.parse(val);
          return Number.isFinite(when) && when <= Date.now();
        }
        return false;
      });
      if (expired || value === '') {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, value);
      }
    }
  }

  has(name) {
    return this.#cookies.has(name);
  }

  /** The `Cookie` request header value. */
  header() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

/**
 * Tiny HTTP client bound to a cookie jar: sends the cookies, stores the new
 * ones, and follows redirects by hand so no Set-Cookie of an intermediate hop
 * is lost (fetch's own redirect handling would drop them).
 */
function createClient(jar, fetchImpl) {
  async function send(url, { method = 'GET', form, headers = {} } = {}) {
    const target = new URL(url, SIL_BASE);
    // Never send the session (or a password) anywhere else than the portal.
    if (target.origin !== SIL_BASE) {
      throw new Error(`Unexpected redirect off the SiL portal (${target.host})`);
    }
    const response = await fetchImpl(target.href, {
      method,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        ...(jar.header() ? { Cookie: jar.header() } : {}),
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...headers,
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    jar.store(response.headers);
    return {
      url: target.href,
      status: response.status,
      location: response.headers.get('location'),
      text: await response.text(),
    };
  }

  /** send(), then follow the 3xx chain (as GET, like a browser after a POST). */
  async function follow(url, options) {
    let result = await send(url, options);
    for (let hop = 0; result.status >= 300 && result.status < 400 && result.location; hop++) {
      if (hop >= MAX_REDIRECTS) {
        throw new Error('Too many redirects during the SiL login');
      }
      result = await send(new URL(result.location, result.url).href);
    }
    return result;
  }

  return { send, follow };
}

/**
 * Parse the hidden inputs of an HTML form (by its name attribute).
 * Mirrors what a browser submits, including the portal's malformed
 * `name='password value='dummy'` input (sent as an empty "password value=").
 * @returns {{ action: string, fields: Record<string, string> } | null}
 */
export function parseForm(html, formName) {
  const formMatch = new RegExp(
    `<form[^>]*name=['"]?${formName}['"]?[^>]*>([\\s\\S]*?)</form>`,
    'i',
  ).exec(html);
  if (!formMatch) {
    return null;
  }
  const action = /action=['"]([^'"]*)['"]/i.exec(formMatch[0])?.[1] ?? '';
  const fields = {};
  for (const [input] of formMatch[1].matchAll(/<input[^>]*>/gi)) {
    const name = /name='([^']*)'|name="([^"]*)"/i.exec(input);
    if (!name) {
      continue;
    }
    const value = /value='([^']*)'|value="([^"]*)"/i.exec(input.slice(name.index + name[0].length));
    fields[name[1] ?? name[2]] = value ? (value[1] ?? value[2]) : '';
  }
  return { action, fields };
}

/** Find the SiL contract to activate from the IAM profiles answer. */
export function pickContractPath(profiles) {
  const app = (profiles?.apps ?? []).find((a) => a.application === 'SIL');
  if (!app) {
    return null;
  }
  if (typeof app.urlapplication === 'string' && app.urlapplication.startsWith(ACTIVATE_PATH)) {
    return app.urlapplication;
  }
  const ref = app.active || app.defaut;
  return ref ? `${ACTIVATE_PATH}${encodeURIComponent(ref)}` : null;
}

/**
 * Log in with the account email and password.
 * @param {{ email: string, password: string, contract_ref?: string }} credentials
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string>} the Cookie header of the logged-in session
 * @throws {SilCredentialsError} when the portal rejects the email/password
 * @throws {SilAuthError} when the flow changed (unknown step, terms to accept)
 */
export async function login({ email, password, contract_ref = '' }, fetchImpl = globalThis.fetch) {
  if (!email || !password) {
    throw new SilCredentialsError('No email/password configured');
  }
  if (contract_ref && !/^\d+$/.test(contract_ref)) {
    throw new SilCredentialsError('The contract reference must be a number');
  }
  const jar = new CookieJar();
  const http = createClient(jar, fetchImpl);

  // 1. A protected URL starts the F5 session and lands on its auto-post page.
  const start = await http.follow(ENTRY_URL);
  const loginPage =
    /\.action\s*=\s*unescape\(\s*["']([^"']+)["']\s*\)/.exec(start.text)?.[1] ?? DEFAULT_LOGIN_PAGE;
  const loginUrl = new URL(loginPage, SIL_BASE);
  const gotoPath = loginUrl.searchParams.get('goto') ?? '/hors-arbo/-my-home';

  // 2. Submit the auto-post form like the browser does (opens the IAM page).
  await http.follow(loginUrl.href, {
    method: 'POST',
    form: { client_data: 'SecurityDevice', post_url: `${SIL_BASE}/my.policy` },
  });

  // 3. The credentials.
  const confirm = await http.send(CONFIRM_URL, {
    method: 'POST',
    form: { goto: gotoPath, pwd: password, email },
    headers: { Accept: '*/*', Origin: SIL_BASE, Referer: loginUrl.href },
  });
  if (confirm.status >= 500) {
    throw new Error(`SiL login HTTP ${confirm.status}`);
  }
  let next;
  try {
    next = JSON.parse(confirm.text)?.['redirect-to'];
  } catch {
    next = undefined;
  }
  if (typeof next !== 'string' || !next) {
    throw new SilCredentialsError(`Login rejected (HTTP ${confirm.status}) - check email/password`);
  }

  // 4. Terms check -> auto_login form carrying the one-time F5 token.
  const check = await http.follow(next, { headers: { Referer: loginUrl.href } });
  const form = parseForm(check.text, 'auto_login');
  if (!form || !form.fields.username) {
    throw new SilAuthError(
      'Unexpected login step (new terms of use to accept?) - log in once in a browser',
    );
  }

  // 5. Hand the token to F5; its redirect chain completes the session.
  await http.follow(new URL(form.action || '/my.policy', SIL_BASE).href, {
    method: 'POST',
    form: form.fields,
    headers: { Origin: SIL_BASE, Referer: check.url },
  });
  if (!jar.has('MRHSession')) {
    throw new SilAuthError('Login did not open a portal session');
  }

  // 6. Activate the SiL contract the data requests will read.
  let contractPath = contract_ref ? `${ACTIVATE_PATH}${contract_ref}` : null;
  if (!contractPath) {
    const profiles = await http.send(PROFILES_URL, {
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    });
    try {
      contractPath = pickContractPath(JSON.parse(profiles.text));
    } catch {
      contractPath = null;
    }
    if (!contractPath) {
      throw new SilAuthError('No SiL contract found on this account');
    }
  }
  await http.follow(contractPath);

  logger.info('Logged in to the SiL portal');
  return jar.header();
}

/**
 * The session used by the polls and actions.
 *
 * - With an email + password: logs in on first use, reuses the cookie, and
 *   logs in again ONCE when the portal answers "session expired".
 * - Without: falls back to the manually pasted cookie (config.cookie).
 *
 * Rejected credentials are not retried until they change (or the user runs
 * the test action with `force`), so the hourly poll can never lock the account.
 */
export function createSession({
  fetchImpl = globalThis.fetch,
  loginImpl = login,
  fetchDailyImpl = fetchDaily,
  fetchQuarterHoursImpl = fetchQuarterHours,
} = {}) {
  let cookie = null;
  let cookieFor = null; // credentials the cookie belongs to
  let rejectedFor = null; // credentials the portal refused
  let pending = null; // in-flight login, shared by concurrent callers

  const keyOf = (config) => `${config.email}\n${config.password}\n${config.contract_ref}`;

  async function freshCookie(config, force) {
    const key = keyOf(config);
    if (rejectedFor === key && !force) {
      throw new SilCredentialsError('Login previously rejected - check email/password');
    }
    pending ??= loginImpl(config, fetchImpl).finally(() => {
      pending = null;
    });
    try {
      cookie = await pending;
      cookieFor = key;
      rejectedFor = null;
      return cookie;
    } catch (err) {
      cookie = null;
      if (err instanceof SilCredentialsError) {
        rejectedFor = key;
      }
      throw err;
    }
  }

  /**
   * Run `request(configWithCookie)` with a valid session: logs in when needed
   * and once more when the portal answers "session expired".
   */
  async function withSession(config, request, { force = false } = {}) {
    if (!hasCredentials(config)) {
      return request(config);
    }
    const reused = cookie !== null && cookieFor === keyOf(config);
    const current = reused ? cookie : await freshCookie(config, force);
    try {
      return await request({ ...config, cookie: current });
    } catch (err) {
      // A just-obtained session that is refused is not retried (no loop).
      if (!(err instanceof SilAuthError) || !reused) {
        throw err;
      }
      logger.info('SiL session expired, logging in again');
      const renewed = await freshCookie(config, force);
      return request({ ...config, cookie: renewed });
    }
  }

  return {
    withSession,
    /**
     * fetchDaily() with automatic login.
     * @param {{ force?: boolean }} [options] force: retry rejected credentials
     */
    fetchDaily(config, startDate, endDate, options) {
      return withSession(config, (c) => fetchDailyImpl(c, startDate, endDate), options);
    },
    /** fetchQuarterHours() with automatic login. */
    fetchQuarterHours(config, startDate, endDate, options) {
      return withSession(config, (c) => fetchQuarterHoursImpl(c, startDate, endDate), options);
    },
  };
}

/** True when the config carries an email and a password (login mode). */
export function hasCredentials(config) {
  return Boolean(config.email && config.password);
}

/** The process-wide session. */
export const silSession = createSession();
