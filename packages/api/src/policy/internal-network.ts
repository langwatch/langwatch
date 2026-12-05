/**
 * `/api/internal/*` answers only callers inside the deployment's own network (ADR-224).
 * Spec: specs/security/internal-routes-private-network.feature
 */
import { BlockList, isIP } from "node:net";

import { HandledError } from "@langwatch/handled-error";

import type { HttpExchange, HttpMiddleware } from "../hosting/http-mux.ts";
import { canonicalErrorAnswer } from "../rest/response.ts";

/** The prefix whose routes are the deployment's private control plane. */
export const INTERNAL_ROUTE_PREFIX = "/api/internal";

/** Headers a proxy or edge writes; our own in-cluster callers send none of them. */
export const PROXY_HEADERS = [
  "cf-ray",
  "cf-connecting-ip",
  "true-client-ip",
  "x-forwarded-for",
  "forwarded",
  "x-real-ip",
] as const;

/** Why a call to an internal route was refused, as the log line and the error name it. */
export type InternalNetworkRefusalReason =
  | "internal_route_via_proxy"
  | "internal_route_public_peer"
  | "internal_route_unknown_peer";

/** An internal route was called from outside the deployment's private network. */
export class InternalRouteOutsideNetworkError extends HandledError {
  declare readonly code: "forbidden";

  constructor(reason: InternalNetworkRefusalReason) {
    super("forbidden", "This address only answers calls from inside the deployment's network", {
      httpStatus: 403,
      fault: "customer",
      meta: { reason },
    });
    this.name = "InternalRouteOutsideNetworkError";
  }
}

type InternalNetworkLogger = Readonly<{ warn(context: object, message: string): void }>;

/** Loopback, RFC 1918, carrier-grade NAT (some pod networks) and IPv6 unique local addresses. */
const PRIVATE_NETWORK = (() => {
  const set = new BlockList();
  set.addSubnet("127.0.0.0", 8, "ipv4");
  set.addSubnet("10.0.0.0", 8, "ipv4");
  set.addSubnet("172.16.0.0", 12, "ipv4");
  set.addSubnet("192.168.0.0", 16, "ipv4");
  set.addSubnet("100.64.0.0", 10, "ipv4");
  set.addAddress("::1", "ipv6");
  set.addSubnet("fc00::", 7, "ipv6");
  return set;
})();

export class InternalNetworkGate implements HttpMiddleware {
  /** `enabled: false` is the operator's opt-out (INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY=false). */
  static create({
    enabled,
    logger,
  }: {
    enabled: boolean;
    logger: InternalNetworkLogger;
  }): InternalNetworkGate {
    return new InternalNetworkGate(enabled, logger);
  }

  private constructor(
    private readonly enabled: boolean,
    private readonly logger: InternalNetworkLogger,
  ) {}

  handle(exchange: HttpExchange): Response | undefined {
    if (!this.enabled) return void 0;

    const { request, socketAddress } = exchange;
    const path = new URL(request.url).pathname;
    if (!isInternalPath(path)) return void 0;

    const peer = socketAddress ? normalisedAddress(socketAddress) : void 0;
    const reason = refusalReasonOf({ headers: request.headers, peer });
    if (reason === null) return void 0;

    // Raw addresses on purpose: naming the caller is the point of this line (ADR-224).
    this.logger.warn(
      {
        code: reason,
        status: 403,
        method: request.method,
        path,
        clientAddress: peer ?? null,
        userAgent: request.headers.get("user-agent"),
        cfRay: request.headers.get("cf-ray"),
        cfConnectingIp: request.headers.get("cf-connecting-ip"),
        forwardedFor: request.headers.get("x-forwarded-for"),
        gatewayNodeId: request.headers.get("x-langwatch-gateway-node"),
      },
      `internal route refused: ${reason}`,
    );

    return canonicalErrorAnswer(new InternalRouteOutsideNetworkError(reason));
  }
}

/**
 * `/api/internal` and every path beneath it, never a sibling such as `/api/internal-status`.
 * Percent-encoding, repeated slashes and letter case are read the way a lenient router might.
 */
export function isInternalPath(path: string): boolean {
  return spellingsOf(path).some(
    (candidate) =>
      candidate === INTERNAL_ROUTE_PREFIX || candidate.startsWith(`${INTERNAL_ROUTE_PREFIX}/`),
  );
}

function spellingsOf(path: string): string[] {
  const decoded = safelyDecoded(path);
  return [path, decoded].map((spelling) => spelling.replace(/\/{2,}/g, "/").toLowerCase());
}

function safelyDecoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Why a call with these headers from this peer is refused, or null when it is admitted. */
export function refusalReasonOf({
  headers,
  peer,
}: {
  headers: Headers;
  peer: string | undefined;
}): InternalNetworkRefusalReason | null {
  if (PROXY_HEADERS.some((name) => headers.has(name))) return "internal_route_via_proxy";
  if (peer === void 0) return "internal_route_unknown_peer";
  if (!isPrivateAddress(peer)) return "internal_route_public_peer";
  return null;
}

/** Whether an address sits in a loopback or private range; an unreadable one never does. */
export function isPrivateAddress(address: string): boolean {
  const normalised = normalisedAddress(address);
  if (normalised === void 0) return false;
  return PRIVATE_NETWORK.check(normalised, isIP(normalised) === 6 ? "ipv6" : "ipv4");
}

/** The socket's address as one IPv4 or IPv6 literal; an IPv4-mapped IPv6 address reads as IPv4. */
function normalisedAddress(address: string): string | undefined {
  const trimmed = address.trim().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(trimmed)?.[1];
  const candidate = mapped ?? trimmed.split("%")[0] ?? "";
  return isIP(candidate) === 0 ? void 0 : candidate.toLowerCase();
}
