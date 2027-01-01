import type { AddressInfo } from "node:net";
import { Worker } from "node:worker_threads";

import {
  CLIENT_ERROR_STATUS_LINES,
  QUIET_CLIENT_ERROR_CODES,
  redactedRequestHead,
  REFUSED_BEFORE_ROUTING,
} from "./client-error.ts";
import { DOOR_PEER_HEADER } from "./door-peer.ts";
import { NOT_HANDLED_DRAINING, NOT_HANDLED_HEADER } from "./not-handled.ts";
import { REQUEST_BODY_TIMEOUT_MS } from "./request-body-deadline.ts";

/** The kubelet's path; answered in the thread from the heartbeat, never proxied. */
export const LIVENESS_PATH = "/healthz";
/** Answered in the thread once the main thread latched ready; until then the main thread says. */
export const READINESS_PATH = "/readyz";

/**
 * A saturated worker can pin its loop for over a minute of legitimate work, so the probe judges
 * the loop by how long its heartbeat has not moved, against a budget far beyond that.
 * Values are main's (platform/app/src/server/workers/startWorkers.ts).
 */
export const HEARTBEAT_INTERVAL_MS = 1_000;
export const HEARTBEAT_STALL_BUDGET_MS = 5 * 60 * 1000;
/**
 * How long the main loop's heartbeat may stand still while a proxied request waits on it. A
 * request on a turning loop waits as long as its handler takes (a long poll, a slow export).
 */
export const MAIN_THREAD_PROXY_TIMEOUT_MS = 10_000;

/** Node's own timeouts on a process's public listener, as Node names them (#9666). */
export const PUBLIC_LISTENER_TIMEOUTS = {
  /** Above the 60s idle reuse of ALB and nginx, so Node never closes a socket a proxy reuses. */
  keepAliveTimeout: 65_000,
  headersTimeout: 66_000,
  /** Node's 300s; a listener whose routes declare a longer body allowance raises it to theirs. */
  requestTimeout: REQUEST_BODY_TIMEOUT_MS,
} as const;
/**
 * How long the door goes on reading a body it already answered before it closes, as nginx's
 * lingering close: until the body ends, a quiet spell, a hard cap or a byte budget, first wins.
 */
export const LINGERING_CLOSE = { idleMs: 5_000, maxMs: 30_000, maxBytes: 1024 ** 3 } as const;
export type LingeringClose = Readonly<{ idleMs: number; maxMs: number; maxBytes: number }>;
/** A door proxying to another listener never cuts a body first: the listener behind it decides. */
export const PROXY_DOOR_REQUEST_TIMEOUT_MS = 2 * 60 * 60_000;
/** The listener's timeouts as read back; `timeout` (idle socket) stays Node's default, off. */
export type ListenerTimeouts = Readonly<{
  keepAliveTimeout: number;
  headersTimeout: number;
  requestTimeout: number;
  timeout: number;
}>;

const BIND_HANDOVER_MS = 10_000;
/**
 * RFC 9110 7.6.1: headers that describe one connection, never relayed. A `Connection: keep-alive`
 * relayed onto a socket the thread closes lets a pooling client send on it and get Node's 400.
 */
const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
];
/** How long a caller turned away by the upgrade console waits before trying again. */
export const UPGRADE_RETRY_AFTER_SECONDS = 10;

/** The failure console's forms (UPGRADE-CONSOLE, 2026-10-09); answered only while it shows. */
export const UPGRADE_CONSOLE_PATH = "/_upgrade/console";
export const UPGRADE_RETRY_PATH = "/_upgrade/retry";
/** D3: the token is swapped once for this cookie, void once the console lifts or the api ends. */
export const UPGRADE_CONSOLE_COOKIE = "langwatch_upgrade_console";
/** D2: a console token opens the console once, within this long of being printed. */
export const UPGRADE_CONSOLE_TOKEN_TTL_MS = 30 * 60_000;
/** D4: wrong tokens a process takes in a minute before every submission answers 429. */
export const UPGRADE_CONSOLE_WRONG_TOKENS_PER_MINUTE = 5;

/** A failed upgrade run, shown only to a console session. D1: the thread gets the token's hash. */
export type UpgradeConsole = Readonly<{
  /** Exact paths still proxied while the console shows: the health routes. */
  passThrough?: readonly string[];
  failedSteps: readonly Readonly<{ id: string; error: string | null }>[];
  logTail: readonly string[];
  tokenSha256: string;
  /** The thread starts the token's clock on its own, so no time crosses threads. */
  tokenTtlMs: number;
}>;

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const OPERATOR_TITLE = "LangWatch's upgrade needs an operator";

/** The plain page the door shows before the app can: the upgrade console, the npx boot page. */
export function renderConsolePage({
  title,
  body,
}: {
  title: string;
  body: readonly string[];
}): string {
  return [
    "<!doctype html>",
    `<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>`,
    "<style>body{font-family:system-ui,sans-serif;max-width:48rem;margin:10vh auto;padding:0 1rem;color:#1a1a1a}pre{overflow:auto;background:#f4f4f4;padding:.5rem}</style>",
    "</head><body>",
    ...body,
    "</body></html>",
  ].join("");
}

/** A failed upgrade's page to anyone without a console session: no step, error, host or version. */
export function renderUpgradeConsoleLogin({ refused }: { refused: boolean }): string {
  return renderConsolePage({
    title: OPERATOR_TITLE,
    body: [
      "<h1>LangWatch's upgrade needs an operator</h1>",
      refused
        ? `<p><strong>That token was not accepted.</strong> A token opens the console once, within ${UPGRADE_CONSOLE_TOKEN_TTL_MS / 60_000} minutes; restart the api to print a new one.</p>`
        : "",
      "<p>Enter the console token this api printed in its log when the upgrade failed.</p>",
      `<form method="post" action="${UPGRADE_CONSOLE_PATH}"><input type="password" name="token" autocomplete="off" required aria-label="Console token"> <button type="submit">Open the console</button></form>`,
    ],
  });
}

/** The console a session sees: the failed steps, the run's last lines, Retry. */
export function renderUpgradeConsole({
  failedSteps,
  logTail,
}: Pick<UpgradeConsole, "failedSteps" | "logTail">): string {
  const steps = failedSteps
    .map(({ id, error }) => `<li><code>${escapeHtml(id)}</code>: ${escapeHtml(error ?? "")}</li>`)
    .join("");
  return renderConsolePage({
    title: OPERATOR_TITLE,
    body: [
      "<h1>The upgrade failed</h1>",
      steps === "" ? "" : `<p>Failed steps:</p><ul>${steps}</ul>`,
      `<p>The last ${logTail.length} lines of the run's log:</p><pre>${escapeHtml(logTail.join("\n"))}</pre>`,
      `<form method="post" action="${UPGRADE_RETRY_PATH}"><button type="submit">Retry</button></form>`,
    ],
  });
}

/**
 * Plain CommonJS, Node built-ins only, evaluated with `eval: true` so no file has to resolve
 * under any bundler. It owns the public port: the liveness path from the heartbeat, anything
 * else (upgrades included) proxied to the main thread's loopback listener.
 */
const LIVENESS_THREAD_SOURCE = `
const crypto = require("node:crypto");
const http = require("node:http");
const net = require("node:net");
const { parentPort, workerData } = require("node:worker_threads");
const heartbeat = new BigInt64Array(workerData.heartbeat);
const readiness = new Int32Array(workerData.readiness);
let lastBeat = Atomics.load(heartbeat, 0);
let lastBeatSeenAt = Date.now();
const stalledMs = () => {
  const beat = Atomics.load(heartbeat, 0);
  if (beat !== lastBeat) {
    lastBeat = beat;
    lastBeatSeenAt = Date.now();
  }
  return Date.now() - lastBeatSeenAt;
};
const target = { host: "127.0.0.1", port: workerData.proxyPort };
let proxiesLiveness = false;
let consoleHold = null;
const sessions = [];
let wrongTokensAt = [];
const sha256 = (value) => crypto.createHash("sha256").update(value).digest();
const answerUpgrading = (req, res) => {
  req.resume();
  res.writeHead(503, {
    "Content-Type": "text/plain",
    "Retry-After": String(workerData.retryAfterSeconds),
    "Cache-Control": "no-store",
  }).end("LangWatch is upgrading");
};
const answerConsole = (res, status, page, headers) => {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    ...headers,
  }).end(page);
};
const hasSession = (req) => {
  const prefix = workerData.consoleCookie + "=";
  const pair = String(req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (pair === undefined) return false;
  const hashed = sha256(pair.slice(prefix.length));
  return sessions.some((session) => crypto.timingSafeEqual(session, hashed));
};
// CONSOLE-FOLLOWUPS: the browser's Sec-Fetch-Site decides; without it, Origin's host must be Host.
const crossSite = (req) => {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin";
  if (req.headers.origin === undefined) return false;
  try {
    return new URL(req.headers.origin).host !== req.headers.host;
  } catch {
    return true;
  }
};
const openConsole = (req, res, token) => {
  const held = consoleHold;
  if (held === null) return answerUpgrading(req, res);
  const now = Date.now();
  wrongTokensAt = wrongTokensAt.filter((at) => now - at < 60000);
  if (wrongTokensAt.length >= workerData.wrongTokensPerMinute) {
    res.writeHead(429, { "Content-Type": "text/plain", "Retry-After": "60", "Cache-Control": "no-store" }).end("Too many wrong console tokens; wait a minute");
    return;
  }
  const matches = crypto.timingSafeEqual(sha256(token), held.tokenSha256);
  if (!matches || held.used || now >= held.expiresAt) {
    wrongTokensAt.push(now);
    answerConsole(res, 403, held.refusedPage);
    return;
  }
  held.used = true;
  const session = crypto.randomBytes(32).toString("base64url");
  sessions.push(sha256(session));
  const secure = req.socket.encrypted || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.writeHead(303, {
    Location: "/",
    "Cache-Control": "no-store",
    "Set-Cookie": workerData.consoleCookie + "=" + session + "; HttpOnly; SameSite=Strict; Path=/" + secure,
  }).end();
};
const answerFailed = (req, res) => {
  const path = String(req.url).split("?")[0];
  if (req.method === "POST" && path === workerData.consolePath) {
    // CONSOLE-TOKEN-ORIGIN: a drive-by page's guesses are refused before they reach the limiter.
    if (crossSite(req)) {
      req.resume();
      return answerConsole(res, 403, consoleHold.loginPage);
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on("end", () => openConsole(req, res, new URLSearchParams(body).get("token") || ""));
    return;
  }
  req.resume();
  if (req.method === "POST" && path === workerData.retryPath) {
    if (crossSite(req) || !hasSession(req)) return answerConsole(res, 403, consoleHold.loginPage);
    consoleHold = null;
    parentPort.postMessage({ type: "retry" });
    res.writeHead(303, { Location: "/", "Cache-Control": "no-store" }).end();
    return;
  }
  if (!String(req.headers.accept || "").includes("text/html")) return answerUpgrading(req, res);
  answerConsole(res, 503, hasSession(req) ? consoleHold.consolePage : consoleHold.loginPage);
};
const unavailable = (res, body) => {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  res.writeHead(503, { "Content-Type": "text/plain" }).end(body);
};
// A declared body still arriving when an answer is written: Node would read the rest up to the
// ceiling, so the answer closes the connection instead (a bodiless request is never pending).
const bodyPending = (req) =>
  !req.complete && (req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] || 0) > 0);
const closeWhenBodyPending = (req, res) => {
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (bodyPending(req)) {
      this.setHeader("connection", "close");
      if (args[0] !== 408) lingerThenClose(req);
    }
    return writeHead.apply(this, args);
  };
};
// Closing on unread bytes makes the kernel send a reset that wipes the answer from a client still
// writing, so Node's close after the answer reads and drops the rest first, within the budgets.
// A 408 closes at once: the slow body is what it refused. Spec: uploads-through-langwatch.feature.
const lingerThenClose = (req) => {
  const socket = req.socket;
  socket.destroySoon = () => {
    if (socket.writable) socket.end();
    const startedAt = Date.now();
    const startedBytes = socket.bytesRead;
    let seenBytes = startedBytes;
    let lastByteAt = startedAt;
    const close = () => {
      clearInterval(watch);
      if (socket.writableFinished) socket.destroy();
      else socket.once("finish", () => socket.destroy());
    };
    const watch = setInterval(() => {
      const now = Date.now();
      if (socket.bytesRead !== seenBytes) {
        seenBytes = socket.bytesRead;
        lastByteAt = now;
      }
      const spent =
        seenBytes - startedBytes >= workerData.linger.maxBytes ||
        now - lastByteAt >= workerData.linger.idleMs ||
        now - startedAt >= workerData.linger.maxMs;
      if (spent) close();
    }, Math.max(10, Math.min(250, workerData.linger.idleMs / 4)));
    socket.once("close", () => clearInterval(watch));
    if (req.complete) return close();
    req.once("end", close);
    socket.once("end", close);
    req.unpipe();
    req.resume();
  };
};
const server = http.createServer((req, res) => {
  closeWhenBodyPending(req, res);
  if (req.url === workerData.livenessPath && !proxiesLiveness) {
    const stalled = stalledMs();
    if (stalled > workerData.stallBudgetMs) {
      unavailable(res, "main loop stalled " + Math.round(stalled / 1000) + "s");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    return;
  }
  if (req.url === workerData.readinessPath && Atomics.load(readiness, 0) === 1) {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ready");
    return;
  }
  // UIW-7: only a failed first install's console stands in front of the routes (NO-HOLDS).
  const routePath = String(req.url).split("?")[0];
  const healthRoute = routePath === workerData.readinessPath || routePath === workerData.livenessPath;
  if (consoleHold !== null && !healthRoute && !consoleHold.passThrough.includes(routePath)) {
    answerFailed(req, res);
    return;
  }
  proxy(req, res);
});
// Node's default answers, kept, plus a word to the main thread naming what failed to parse.
server.on("clientError", (error, socket) => {
  const code = error && error.code;
  if (!workerData.quietClientErrors.includes(code)) {
    const head = error.rawPacket ? Buffer.from(error.rawPacket).subarray(0, 2048).toString("latin1") : "";
    parentPort.postMessage({ type: "clientError", code: code, head: head });
  }
  if (!socket.writable) return socket.destroy();
  const status = workerData.clientErrorStatusLines[code] || "400 Bad Request";
  socket.end("HTTP/1.1 " + status + "\\r\\nConnection: close\\r\\n\\r\\n", () => socket.destroy());
});
// The thread owns its client's connection, so the main thread's hop-by-hop headers stay behind.
const endToEnd = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !workerData.hopByHopHeaders.includes(name)));
// The main thread's peer is this thread: who really called goes along, under the shared secret.
const peerOf = (req) => workerData.peerSecret + " " + (req.socket.remoteAddress || "");
const proxy = (req, res) => {
  // Kept alive, the main thread never closes on body bytes it left unread: the thread closes it.
  const forwarded = { ...req.headers, connection: "keep-alive" };
  delete forwarded[workerData.peerHeader];
  if (workerData.peerSecret !== undefined) forwarded[workerData.peerHeader] = peerOf(req);
  const upstream = http.request({ ...target, method: req.method, path: req.url, headers: forwarded, agent: false });
  const timer = setInterval(() => {
    if (stalledMs() < workerData.proxyTimeoutMs) return;
    clearInterval(timer);
    upstream.destroy();
    unavailable(res, "main thread did not answer");
  }, Math.min(1000, Math.max(10, workerData.proxyTimeoutMs / 4)));
  res.on("close", () => {
    clearInterval(timer);
    if (!res.writableEnded) upstream.destroy();
  });
  upstream.on("response", (reply) => {
    clearInterval(timer);
    const headers = endToEnd(reply.headers);
    // A draining main thread takes no new work: close this connection so the proxy goes elsewhere.
    if (reply.headers[workerData.notHandledHeader] === workerData.notHandledDraining) {
      headers.connection = "close";
    }
    // An answer before the whole body arrived: the rest is the door's to drop, never forwarded.
    if (!req.complete) {
      req.unpipe(upstream);
      req.resume();
    }
    res.writeHead(reply.statusCode ?? 502, headers);
    reply.pipe(res);
    reply.once("end", () => upstream.destroy());
  });
  upstream.on("error", () => {
    clearInterval(timer);
    unavailable(res, "main thread did not answer");
  });
  req.pipe(upstream);
};
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  if (consoleHold !== null) {
    socket.end("HTTP/1.1 503 Service Unavailable\\r\\nRetry-After: " + workerData.retryAfterSeconds + "\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n");
    return;
  }
  // Read now: a caller gone by the time the connection opens no longer has an address.
  const peer = peerOf(req);
  const upstream = net.connect(target, () => {
    let lines = req.method + " " + req.url + " HTTP/" + req.httpVersion + "\\r\\n";
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i].toLowerCase() === workerData.peerHeader) continue;
      lines += req.rawHeaders[i] + ": " + req.rawHeaders[i + 1] + "\\r\\n";
    }
    if (workerData.peerSecret !== undefined) {
      lines += workerData.peerHeader + ": " + peer + "\\r\\n";
    }
    upstream.write(lines + "\\r\\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
// PUBLIC_LISTENER_TIMEOUTS: a proxy's idle reuse outlived; the request body bound is the caller's.
Object.assign(server, workerData.listenerTimeouts);
const deadline = Date.now() + workerData.handoverMs;
const bind = () => server.listen(workerData.port);
const listenerTimeouts = () => ({
  keepAliveTimeout: server.keepAliveTimeout,
  headersTimeout: server.headersTimeout,
  requestTimeout: server.requestTimeout,
  timeout: server.timeout,
});
server.on("listening", () =>
  parentPort.postMessage({ type: "listening", address: server.address(), listenerTimeouts: listenerTimeouts() }));
server.on("error", (error) => {
  if (error.code === "EADDRINUSE" && Date.now() < deadline) {
    setTimeout(bind, 250);
    return;
  }
  parentPort.postMessage({ type: "failed", code: error.code, message: error.message });
});
parentPort.on("message", (message) => {
  if (message.type === "proxyTo") {
    target.port = message.port;
    proxiesLiveness = message.proxiesLiveness === true;
    parentPort.postMessage({ type: "proxying" });
    return;
  }
  if (message.type === "lift") {
    consoleHold = null;
    sessions.length = 0;
    parentPort.postMessage({ type: "lifted" });
    return;
  }
  if (message.type === "console") {
    // CONSOLE-FOLLOWUPS: a session opened one failed run's console, never the next run's.
    sessions.length = 0;
    consoleHold = {
      passThrough: message.passThrough,
      loginPage: message.loginPage,
      refusedPage: message.refusedPage,
      consolePage: message.consolePage,
      tokenSha256: Buffer.from(message.tokenSha256, "hex"),
      expiresAt: Date.now() + message.tokenTtlMs,
      used: false,
    };
    return;
  }
  if (message.type !== "close") return;
  server.close(() => parentPort.postMessage({ type: "closed" }));
  server.closeIdleConnections();
  setTimeout(() => {
    parentPort.postMessage({ type: "stragglers" });
    server.closeAllConnections();
  }, message.graceMs).unref();
});
bind();
`;

/**
 * The main loop's heartbeat: a counter in shared memory it bumps while it turns. The thread
 * dates each change on its own clock, so no time crosses threads; Atomics keeps reads whole.
 */
export type Heartbeat = Readonly<{
  buffer: SharedArrayBuffer;
  stop: () => void;
}>;

export function startHeartbeat({ intervalMs }: { intervalMs: number }): Heartbeat {
  const beats = new BigInt64Array(new SharedArrayBuffer(8));
  const timer = setInterval(() => Atomics.add(beats, 0, 1n), intervalMs);
  timer.unref();
  return { buffer: beats.buffer as SharedArrayBuffer, stop: () => clearInterval(timer) };
}

type ThreadMessage =
  | { type: "listening"; address: AddressInfo; listenerTimeouts: ListenerTimeouts }
  | { type: "failed"; code?: string; message: string }
  | { type: "closed" }
  | { type: "lifted" }
  | { type: "proxying" }
  | { type: "retry" }
  | { type: "stragglers" }
  | { type: "clientError"; code?: string; head: string };

export type LivenessLogger = Readonly<{
  info: (obj: object, msg: string) => void;
  warn?: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}>;

/** The thread that owns a process's public door while its main loop does the work. */
export type LivenessThread = Readonly<{
  address: AddressInfo;
  /** The public listener's timeouts as the thread set them. */
  listenerTimeouts: ListenerTimeouts;
  /** Stops accepting, gives in-flight requests `graceMs`, destroys the rest, ends the thread. */
  close: (options: { graceMs: number }) => Promise<void>;
  /** Takes the failure console down: every request reaches the main thread again. */
  liftConsole: () => Promise<void>;
  /** Shows the failure console; true once a console session pressed Retry, false if it ended. */
  holdConsole: (upgradeConsole: UpgradeConsole) => Promise<boolean>;
  /**
   * Sends every later request to `port` on loopback instead (the npx CLI's boot hand-over);
   * with `proxiesLiveness`, /healthz is answered by the target too.
   */
  proxyTo: (target: { port: number; proxiesLiveness?: boolean }) => Promise<void>;
}>;

/** Starts the thread and resolves once it is listening; rejects when it cannot bind or start. */
export async function startLivenessThread({
  port,
  heartbeat,
  readiness,
  proxyPort,
  logger,
  stallBudgetMs = HEARTBEAT_STALL_BUDGET_MS,
  proxyTimeoutMs = MAIN_THREAD_PROXY_TIMEOUT_MS,
  requestTimeoutMs,
  linger = LINGERING_CLOSE,
  peerSecret,
}: {
  port: number;
  heartbeat: SharedArrayBuffer;
  /** One Int32 the main thread sets to 1 once ready and back to 0 when it drains. */
  readiness?: SharedArrayBuffer;
  /** The main thread's loopback listener every non-liveness request is proxied to. */
  proxyPort: number;
  logger: LivenessLogger;
  stallBudgetMs?: number;
  proxyTimeoutMs?: number;
  /** Node's `requestTimeout` on the public port: the listener's own, or a door's two hours. */
  requestTimeoutMs: number;
  linger?: LingeringClose;
  /** The `DoorPeer` secret of the listener behind; absent, the thread names no caller to it. */
  peerSecret?: string;
}): Promise<LivenessThread> {
  const thread = new Worker(LIVENESS_THREAD_SOURCE, {
    eval: true,
    workerData: {
      port,
      heartbeat,
      // Absent, the thread never answers readiness itself: every probe reaches the main thread.
      readiness: readiness ?? new SharedArrayBuffer(4),
      proxyPort,
      stallBudgetMs,
      proxyTimeoutMs,
      livenessPath: LIVENESS_PATH,
      readinessPath: READINESS_PATH,
      handoverMs: BIND_HANDOVER_MS,
      retryAfterSeconds: UPGRADE_RETRY_AFTER_SECONDS,
      consolePath: UPGRADE_CONSOLE_PATH,
      retryPath: UPGRADE_RETRY_PATH,
      consoleCookie: UPGRADE_CONSOLE_COOKIE,
      wrongTokensPerMinute: UPGRADE_CONSOLE_WRONG_TOKENS_PER_MINUTE,
      clientErrorStatusLines: CLIENT_ERROR_STATUS_LINES,
      quietClientErrors: QUIET_CLIENT_ERROR_CODES,
      hopByHopHeaders: HOP_BY_HOP_HEADERS,
      peerHeader: DOOR_PEER_HEADER,
      peerSecret,
      notHandledHeader: NOT_HANDLED_HEADER,
      notHandledDraining: NOT_HANDLED_DRAINING,
      listenerTimeouts: { ...PUBLIC_LISTENER_TIMEOUTS, requestTimeout: requestTimeoutMs },
      linger,
    },
  });
  // The main loop keeps its own loopback listener, which is what holds the process open.
  thread.unref();
  let address: AddressInfo;
  let listenerTimeouts: ListenerTimeouts;
  try {
    ({ address, listenerTimeouts } = await listening(thread));
  } catch (error) {
    await thread.terminate();
    throw error;
  }
  const exited = new Promise<void>((resolve) => thread.once("exit", () => resolve()));
  thread.on("error", (error) => logger.error({ error }, "liveness thread failed"));
  thread.on("message", (message: ThreadMessage) => {
    if (message.type !== "clientError") return;
    const fields = { code: message.code, head: redactedRequestHead(message.head), door: "public" };
    if (logger.warn) logger.warn(fields, REFUSED_BEFORE_ROUTING);
    else logger.info(fields, REFUSED_BEFORE_ROUTING);
  });
  return {
    address,
    listenerTimeouts,
    proxyTo: async ({ port: proxyPort, proxiesLiveness }) => {
      const proxying = nextMessage({ thread, type: "proxying" });
      thread.postMessage({ type: "proxyTo", port: proxyPort, proxiesLiveness });
      await Promise.race([proxying, exited]);
    },
    liftConsole: async () => {
      const lifted = nextMessage({ thread, type: "lifted" });
      thread.postMessage({ type: "lift" });
      await Promise.race([lifted, exited]);
    },
    holdConsole: async (upgradeConsole) => {
      const retried = nextMessage({ thread, type: "retry" }).then(() => true);
      thread.postMessage({
        type: "console",
        passThrough: upgradeConsole.passThrough ?? [],
        loginPage: renderUpgradeConsoleLogin({ refused: false }),
        refusedPage: renderUpgradeConsoleLogin({ refused: true }),
        consolePage: renderUpgradeConsole(upgradeConsole),
        tokenSha256: upgradeConsole.tokenSha256,
        tokenTtlMs: upgradeConsole.tokenTtlMs,
      });
      return Promise.race([retried, exited.then(() => false)]);
    },
    close: async ({ graceMs }) => {
      const closed = new Promise<void>((resolve) => {
        thread.on("message", (message: ThreadMessage) => {
          if (message.type === "closed") resolve();
          if (message.type === "stragglers") {
            logger.info(
              { graceMs },
              "connections outlived the drain grace, destroying the stragglers",
            );
          }
        });
      });
      thread.postMessage({ type: "close", graceMs });
      await Promise.race([closed, exited]);
      await thread.terminate();
    },
  };
}

/** Resolves on the thread's next message of `type`. */
function nextMessage({ thread, type }: { thread: Worker; type: ThreadMessage["type"] }) {
  return new Promise<void>((resolve) => {
    const onMessage = (message: ThreadMessage): void => {
      if (message.type !== type) return;
      thread.off("message", onMessage);
      resolve();
    };
    thread.on("message", onMessage);
  });
}

function listening(
  thread: Worker,
): Promise<{ address: AddressInfo; listenerTimeouts: ListenerTimeouts }> {
  return new Promise((resolve, reject) => {
    const onExit = (code: number): void =>
      reject(new Error(`liveness thread exited before listening (code ${code})`));
    const onMessage = (message: ThreadMessage): void => {
      if (message.type === "listening") {
        settle();
        resolve({ address: message.address, listenerTimeouts: message.listenerTimeouts });
      }
      if (message.type === "failed") {
        settle();
        reject(Object.assign(new Error(message.message), { code: message.code }));
      }
    };
    const settle = (): void => {
      thread.off("error", reject);
      thread.off("exit", onExit);
      thread.off("message", onMessage);
    };
    thread.once("error", reject);
    thread.once("exit", onExit);
    thread.on("message", onMessage);
  });
}
