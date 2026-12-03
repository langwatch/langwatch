import type { IncomingMessage, ServerResponse } from "node:http";

import type { OriginCheck } from "@langwatch/api/policy";
import { recordOriginCheck } from "@langwatch/observability/metrics";

import type { Logger } from "@langwatch/observability";

type Listener = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

/**
 * The origin check ahead of a listener, raw doors included: refused is 403 with no body, and
 * log mode counts, logs and serves. Neither header nor secret is logged. Spec:
 * specs/security/origin-check-header.feature
 */
export function originGuarded(options: {
  check: OriginCheck | undefined;
  logger: Logger;
  listener: Listener;
}): Listener {
  const { check, logger, listener } = options;
  if (check === undefined || check.mode === "off") return listener;

  return (request, response) => {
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

    if (!refuse) return listener(request, response);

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
