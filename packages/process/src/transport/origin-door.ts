import type { IncomingMessage, ServerResponse } from "node:http";

import type { OriginCheck } from "@langwatch/api/policy";
import type { Logger } from "@langwatch/observability";
import { recordOriginCheck } from "@langwatch/observability/metrics";

type Listener = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

/**
 * Judges one incoming request (a plain request or a WebSocket upgrade) and says whether to let it
 * through. Flagged ones are counted and logged, never with the header or secret. Absent when off.
 * Spec: specs/security/origin-check-header.feature
 */
export function originAdmits(options: {
  check: OriginCheck | undefined;
  logger: Logger;
  /** The clock the log limit reads; tests pass their own. */
  now?: () => number;
}): ((request: IncomingMessage) => boolean) | undefined {
  const { check, logger } = options;
  if (check === undefined || check.mode === "off") return void 0;
  const shouldLog = logLimit(options.now ?? Date.now);

  return (request) => {
    const { verdict, refuse } = check.judge({
      socketAddress: request.socket?.remoteAddress,
      header: (name) => {
        const value = request.headers[name];
        return Array.isArray(value) ? value.join(",") : value;
      },
    });

    if (verdict === "missing" || verdict === "wrong") {
      report({ verdict, mode: check.mode, request, logger, suppressed: shouldLog(verdict) });
    }

    // Nothing behind the door needs the header, so nothing behind it can leak the secret.
    if (!refuse) stripHeader(request, check.header);

    return !refuse;
  };
}

/** Counts a flagged request, and logs it unless the per-minute limit skips it. */
function report(flagged: {
  verdict: "missing" | "wrong";
  mode: OriginCheck["mode"];
  request: IncomingMessage;
  logger: Logger;
  suppressed: number | false;
}): void {
  const { verdict, mode, request, logger, suppressed } = flagged;
  recordOriginCheck({ verdict, mode: mode === "enforce" ? "enforce" : "log" });
  if (suppressed === false) return;

  const skipped = suppressed > 0 ? { suppressed } : {};
  logger.warn(
    { verdict, mode, ...whoItSaysItIs(request), ...skipped },
    "a request lacked a valid origin header",
  );
}

/**
 * The origin check ahead of a listener, raw doors included: refused is 403 with no body. Takes
 * the process's one `originAdmits`, shared with the upgrade router, so one log limit covers both.
 */
export function originGuarded(options: {
  admits: ((request: IncomingMessage) => boolean) | undefined;
  listener: Listener;
}): Listener {
  const { admits } = options;
  if (admits === undefined) return options.listener;

  return (request, response) => {
    if (admits(request)) return options.listener(request, response);

    response.statusCode = 403;
    response.setHeader("content-length", "0");
    response.end();
  };
}

/** One log line a minute per verdict; the counter carries the total. */
const LOG_INTERVAL_MS = 60_000;

/** False to skip; else how many lines were skipped since the last one (0 for none). */
function logLimit(now: () => number): (verdict: string) => number | false {
  const last = new Map<string, { at: number; skipped: number }>();

  return (verdict) => {
    const entry = last.get(verdict);
    if (entry && now() - entry.at < LOG_INTERVAL_MS) {
      entry.skipped++;
      return false;
    }
    last.set(verdict, { at: now(), skipped: 0 });
    return entry?.skipped ?? 0;
  };
}

/** Drops the origin header, and its raw pair, from a request the check admitted. */
function stripHeader(request: IncomingMessage, header: string): void {
  delete request.headers[header];
  const raw = request.rawHeaders;
  for (let index = raw.length - 2; index >= 0; index -= 2) {
    if ((raw[index] ?? "").toLowerCase() === header) raw.splice(index, 2);
  }
}

/** What a caller chose to say, bounded and stripped of control characters. */
function said(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return void 0;
  const text = Array.isArray(value) ? value.join(",") : value;

  const clean = Array.from(text, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? " " : char;
  });

  return clean.slice(0, 200).join("");
}

/**
 * Enough to report a caller to Cloudflare: the zone a Worker call names (cf-worker), the ray id,
 * the path without its query, and the user agent. Never the origin header.
 */
function whoItSaysItIs(request: IncomingMessage) {
  const path = (request.url ?? "").split("?")[0] ?? "";

  return {
    path: said(path),
    userAgent: said(request.headers["user-agent"]),
    cfWorker: said(request.headers["cf-worker"]),
    cfRay: said(request.headers["cf-ray"]),
  };
}
