/**
 * Security primitives for the standalone MCP HTTP server. The standalone server runs on
 * developer machines and inside clusters with no database of its own, so it cannot look an API
 * key up locally the way the in-app handler does.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { fetchKeepingKeyOnOrigin } from "./redirect-safe-fetch.ts";

// ---------------------------------------------------------------------------
// Bind host
// ---------------------------------------------------------------------------

/**
 * Default listen address. The MCP transport specification says a local server
 * should bind only to loopback, because binding every interface exposes it to
 * anything that can reach the machine.
 */
export const DEFAULT_BIND_HOST = "127.0.0.1";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** True when binding to this host only accepts connections from the machine itself. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(stripBrackets(host.trim().toLowerCase()));
}

// ---------------------------------------------------------------------------
// Origin allowlist
// ---------------------------------------------------------------------------

/**
 * Origins accepted without configuration. A DNS rebinding attack reaches the server through an
 * attacker-controlled hostname that resolves to a loopback address, so the browser sends that
 * attacker hostname in the Origin header.
 */
const ALWAYS_ALLOWED_ORIGIN_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Reduces an origin to `scheme://host[:port]` so comparisons ignore trailing slashes, paths,
 * and case differences. Returns null for anything that is not a usable origin, including the
 * opaque `null` origin sent by sandboxed frames and `file://` pages.
 */
function normalizeOrigin(origin: string): { origin: string; hostname: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(origin.trim());
  } catch {
    return null;
  }
  if (parsed.origin === "null") return null;
  return {
    origin: parsed.origin,
    hostname: stripBrackets(parsed.hostname.toLowerCase()),
  };
}

/** Parses a comma separated origin list into normalized origins. */
export function parseAllowedOrigins(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const parsed = raw
    .split(",")
    .map((entry) => normalizeOrigin(entry)?.origin)
    .filter((entry): entry is string => entry !== undefined);
  return [...new Set(parsed)];
}

/**
 * True when a browser sending this Origin should be allowed through. Loopback
 * origins always pass; everything else has to be configured explicitly. There
 * is deliberately no wildcard: an operator who needs a remote origin lists it.
 */
export function isOriginAllowed({
  origin,
  allowedOrigins,
}: {
  origin: string;
  allowedOrigins: readonly string[];
}): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;

  if (ALWAYS_ALLOWED_ORIGIN_HOSTS.has(normalized.hostname)) return true;

  return allowedOrigins.includes(normalized.origin);
}

// ---------------------------------------------------------------------------
// API key hashing and comparison
// ---------------------------------------------------------------------------

/**
 * Per-process key for deriving identifiers from API keys. Regenerated on every start. The
 * derived values only index in-memory maps and are only compared within one process, so they
 * never need to be reproducible across restarts.
 */
const KEY_DERIVATION_SECRET = randomBytes(32);

/** Derives an opaque identifier from an API key, for use as a map key. */
export function hashApiKey(apiKey: string): string {
  return createHmac("sha256", KEY_DERIVATION_SECRET).update(apiKey).digest("hex");
}

/** Constant-time API key comparison over fixed-length digests. */
export function apiKeysMatch({
  presentedKey,
  expectedKey,
}: {
  presentedKey: string;
  expectedKey: string;
}): boolean {
  const presented = createHmac("sha256", KEY_DERIVATION_SECRET).update(presentedKey).digest();
  const expected = createHmac("sha256", KEY_DERIVATION_SECRET).update(expectedKey).digest();
  return timingSafeEqual(presented, expected);
}

// --------------------------------------------------------------------------- Rate limiter
// (fixed window per client address) Counts reset in whole windows rather than sliding, so a
// burst straddling a window boundary can reach twice maxRequests. That is acceptable for the
// failed-authentication and OAuth limits this backs.
// ---------------------------------------------------------------------------

export interface RateLimiter {
  /** True when this IP is over the limit. Does not increment. */
  isBlocked(ip: string): boolean;
  /** Records one request for this IP. */
  track(ip: string): void;
  /** Drops entries whose window has passed. */
  sweep(): void;
  /** Drops every entry. */
  clear(): void;
}

export function createRateLimiter({
  windowMs,
  maxRequests,
}: {
  windowMs: number;
  maxRequests: number;
}): RateLimiter {
  const entries = new Map<string, { count: number; windowStart: number }>();

  return {
    isBlocked(ip) {
      const entry = entries.get(ip);
      if (!entry || Date.now() - entry.windowStart > windowMs) return false;
      return entry.count >= maxRequests;
    },
    track(ip) {
      const now = Date.now();
      const entry = entries.get(ip);
      if (!entry || now - entry.windowStart > windowMs) {
        entries.set(ip, { count: 1, windowStart: now });
      } else {
        entry.count++;
      }
    },
    sweep() {
      const now = Date.now();
      for (const [ip, entry] of entries) {
        if (now - entry.windowStart > windowMs) entries.delete(ip);
      }
    },
    clear() {
      entries.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// API key verifier
// ---------------------------------------------------------------------------

/**
 * The lightest authenticated read the LangWatch API exposes. It accepts any
 * project API key and returns only the identity of the project behind it, so
 * it answers "is this key real" without granting or costing anything else.
 */
const VERIFY_PATH = "/api/v1/me/project";

export interface ApiKeyVerifier {
  /** True when the LangWatch API recognises this key. */
  verify(apiKey: string): Promise<boolean>;
  /** Drops expired cache entries. */
  sweep(): void;
  /** Drops every cache entry. */
  clear(): void;
}

type VerdictCache = Map<string, { valid: boolean; expiresAt: number }>;

function sweepVerdicts(cache: VerdictCache): void {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now >= entry.expiresAt) cache.delete(key);
  }
}

function rememberVerdict({
  cache,
  hashed,
  valid,
  maxEntries,
  ttlMs,
}: {
  cache: VerdictCache;
  hashed: string;
  valid: boolean;
  maxEntries: number;
  ttlMs: number;
}): void {
  if (cache.size >= maxEntries) {
    sweepVerdicts(cache);
    // Map iteration is insertion ordered, so the first key is the oldest.
    while (cache.size >= maxEntries) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
  }
  cache.set(hashed, { valid, expiresAt: Date.now() + ttlMs });
}

/** The API's verdict on a key: true, false on 401/403, null when it could not answer. */
async function askVerifyEndpoint({
  endpoint,
  apiKey,
  fetchImpl,
  requestTimeoutMs,
}: {
  endpoint: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  requestTimeoutMs: number;
}): Promise<boolean | null> {
  let response: Response;
  try {
    // A redirect to another origin is no answer: neither the key nor its verdict leaves here.
    ({ response } = await fetchKeepingKeyOnOrigin({
      url: `${endpoint}${VERIFY_PATH}`,
      method: "GET",
      headers: { "X-Auth-Token": apiKey },
      // An upstream that never answers would park every request for this key behind it.
      signal: AbortSignal.timeout(requestTimeoutMs),
      crossOrigin: "refuse",
      fetchImpl,
    }));
  } catch {
    return null;
  }

  // Only the status matters. Releasing the body returns the socket to the
  // pool instead of holding it until garbage collection.
  await response.body?.cancel().catch(() => undefined);

  if (response.ok) return true;
  if (response.status === 401 || response.status === 403) return false;
  return null;
}

export function createApiKeyVerifier({
  endpoint,
  positiveTtlMs = 60_000,
  negativeTtlMs = 30_000,
  maxEntries = 10_000,
  requestTimeoutMs = 5_000,
  fetchImpl = fetch,
}: {
  endpoint: string;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  maxEntries?: number;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}): ApiKeyVerifier {
  const cache: VerdictCache = new Map();
  const inFlight = new Map<string, Promise<boolean>>();

  const sweep = (): void => sweepVerdicts(cache);
  const remember = (hashed: string, valid: boolean): void =>
    rememberVerdict({
      cache,
      hashed,
      valid,
      maxEntries,
      ttlMs: valid ? positiveTtlMs : negativeTtlMs,
    });
  const askApi = (apiKey: string) =>
    askVerifyEndpoint({ endpoint, apiKey, fetchImpl, requestTimeoutMs });

  return {
    async verify(apiKey) {
      const hashed = hashApiKey(apiKey);

      const cached = cache.get(hashed);
      if (cached && Date.now() < cached.expiresAt) return cached.valid;

      // Collapse concurrent checks of the same key into one upstream request,
      // so a flood of initialize calls cannot be amplified into a flood of
      // LangWatch API calls.
      const pending = inFlight.get(hashed);
      if (pending) return pending;

      const request = askApi(apiKey)
        .then((result) => {
          // A null result means the API could not answer. Reject the request
          // but do not cache, so a transient upstream failure does not pin the
          // key into the negative cache.
          if (result !== null) remember(hashed, result);
          return result === true;
        })
        .finally(() => {
          inFlight.delete(hashed);
        });

      inFlight.set(hashed, request);
      return request;
    },
    sweep,
    clear() {
      cache.clear();
      inFlight.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

export interface SessionRecord<TTransport> {
  transport: TTransport;
  apiKey: string;
  lastActivityAt: number;
}

export interface SessionReservation<TTransport> {
  /** Hands the reserved slot to the session that was just created. */
  commit(args: { sessionId: string; transport: TTransport }): void;
  /** Returns the slot when the session never came up. */
  release(): void;
}

export interface SessionStore<TTransport> {
  get(sessionId: string): SessionRecord<TTransport> | undefined;
  /**
   * Claims a slot against the per-key cap before a session id exists. Session
   * setup is asynchronous, so without a reservation concurrent requests for
   * one key all pass the cap check while the count is still zero.
   */
  reserve(apiKey: string): SessionReservation<TTransport>;
  /** Reserves and commits in one step, for callers with a session id in hand. */
  add(args: { sessionId: string; transport: TTransport; apiKey: string }): void;
  /** Marks a session as active so the reaper leaves it alone. */
  touch(sessionId: string): void;
  /** Removes a session without closing its transport. */
  remove(sessionId: string): void;
  /** Number of live sessions held for this key. */
  countForKey(apiKey: string): number;
  /** Closes and removes sessions idle for longer than the max age. */
  sweep(): void;
  /** Closes and removes every session. */
  closeAll(): void;
  readonly size: number;
}

/** What a session store holds: the live sessions and how many each hashed key owns. */
interface SessionTable<TTransport> {
  sessions: Map<string, SessionRecord<TTransport>>;
  countByKey: Map<string, number>;
}

function releaseSlot({ countByKey }: { countByKey: Map<string, number> }, apiKey: string): void {
  const hashed = hashApiKey(apiKey);
  const next = (countByKey.get(hashed) ?? 1) - 1;
  if (next <= 0) countByKey.delete(hashed);
  else countByKey.set(hashed, next);
}

function dropSession<TTransport>({
  table,
  sessionId,
  record,
}: {
  table: SessionTable<TTransport>;
  sessionId: string;
  record: SessionRecord<TTransport>;
}): void {
  table.sessions.delete(sessionId);
  releaseSlot(table, record.apiKey);
}

/** Counts a slot for the key now; the session lands on commit, or the slot is given back. */
function reserveSlot<TTransport>({
  table,
  apiKey,
}: {
  table: SessionTable<TTransport>;
  apiKey: string;
}): SessionReservation<TTransport> {
  const hashed = hashApiKey(apiKey);
  table.countByKey.set(hashed, (table.countByKey.get(hashed) ?? 0) + 1);
  let settled = false;

  return {
    commit({ sessionId, transport }) {
      if (settled) return;
      settled = true;

      const existing = table.sessions.get(sessionId);
      if (existing) dropSession({ table, sessionId, record: existing });

      // The count already carries this slot from the reservation.
      table.sessions.set(sessionId, {
        transport,
        apiKey,
        lastActivityAt: Date.now(),
      });
    },
    release() {
      if (settled) return;
      settled = true;
      releaseSlot(table, apiKey);
    },
  };
}

export function createSessionStore<TTransport>({
  maxAgeMs,
  closeTransport,
}: {
  maxAgeMs: number;
  closeTransport: (transport: TTransport) => void;
}): SessionStore<TTransport> {
  // A Map rather than a plain object: session ids come from request headers,
  // and an object would let `__proto__` reach the prototype chain.
  const sessions = new Map<string, SessionRecord<TTransport>>();
  const countByKey = new Map<string, number>();

  const table: SessionTable<TTransport> = { sessions, countByKey };
  const reserve = (apiKey: string) => reserveSlot({ table, apiKey });
  const drop = (sessionId: string, record: SessionRecord<TTransport>) =>
    dropSession({ table, sessionId, record });

  return {
    get(sessionId) {
      return sessions.get(sessionId);
    },
    reserve,
    add({ sessionId, transport, apiKey }) {
      reserve(apiKey).commit({ sessionId, transport });
    },
    touch(sessionId) {
      const record = sessions.get(sessionId);
      if (record) record.lastActivityAt = Date.now();
    },
    remove(sessionId) {
      const record = sessions.get(sessionId);
      if (record) drop(sessionId, record);
    },
    countForKey(apiKey) {
      return countByKey.get(hashApiKey(apiKey)) ?? 0;
    },
    sweep() {
      const now = Date.now();
      for (const [sessionId, record] of sessions) {
        if (now - record.lastActivityAt > maxAgeMs) {
          drop(sessionId, record);
          closeTransport(record.transport);
        }
      }
    },
    closeAll() {
      for (const [sessionId, record] of sessions) {
        drop(sessionId, record);
        closeTransport(record.transport);
      }
    },
    get size() {
      return sessions.size;
    },
  };
}

/** An OAuth access token and the API key it was minted from. */
export interface OAuthTokenEntry {
  apiKey: string;
  expiresAt: number;
}

/**
 * Makes room for one more token before it is issued. Tokens outlive the requests that created
 * them, so a key asking for them in a loop would otherwise retain entries until each expired.
 */
export function admitOAuthToken({
  apiKey,
  tokens,
  maxPerKey,
}: {
  apiKey: string;
  tokens: Map<string, OAuthTokenEntry>;
  maxPerKey: number;
}): void {
  const now = Date.now();
  const held: { token: string; expiresAt: number }[] = [];

  for (const [token, entry] of tokens) {
    if (now >= entry.expiresAt) {
      tokens.delete(token);
      continue;
    }
    if (entry.apiKey === apiKey) {
      held.push({ token, expiresAt: entry.expiresAt });
    }
  }

  // Oldest first, so the longest-standing tokens give way to the new one.
  held.sort((a, b) => a.expiresAt - b.expiresAt);
  for (let i = 0; i <= held.length - maxPerKey; i += 1) {
    tokens.delete(held[i]!.token);
  }
}
