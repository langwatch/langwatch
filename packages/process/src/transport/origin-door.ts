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
}): ((request: IncomingMessage) => boolean) | undefined {
  const { check, logger } = options;
  if (check === undefined || check.mode === "off") return void 0;

  return (request) => {
    const { verdict, refuse } = check.judge({
      socketAddress: request.socket?.remoteAddress,
      header: (name) => {
        const value = request.headers[name];
        return Array.isArray(value) ? value.join(",") : value;
      },
    });

    if (verdict === "missing" || verdict === "wrong") {
      recordOriginCheck({ verdict, mode: check.mode === "enforce" ? "enforce" : "log" });
      logger.warn(
        { verdict, mode: check.mode, ...whoItSaysItIs(request) },
        "a request lacked a valid origin header",
      );
    }

    return !refuse;
  };
}

/** The origin check ahead of a listener, raw doors included: refused is 403 with no body. */
export function originGuarded(options: {
  check: OriginCheck | undefined;
  logger: Logger;
  listener: Listener;
}): Listener {
  const admits = originAdmits(options);
  if (admits === undefined) return options.listener;

  return (request, response) => {
    if (admits(request)) return options.listener(request, response);

    response.statusCode = 403;
    response.setHeader("content-length", "0");
    response.end();
  };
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
