/**
 * `/api/internal/*` answers only callers inside the deployment's own network (ADR-224).
 * Spec: specs/security/internal-routes-private-network.feature
 */
import { BlockList, isIP } from "node:net";

import { HandledError } from "@langwatch/handled-error";

import type { HttpExchange, HttpMiddleware } from "../hosting/http-mux.ts";
import { canonicalErrorAnswer } from "../rest/response.ts";
import { trustedHopRange } from "./client-address.ts";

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

/** RFC 1918, carrier-grade NAT (some pod networks) and IPv6 unique local addresses. */
const BUILT_IN_PRIVATE_RANGES = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "fc00::/7",
] as const;

const PRIVATE_NETWORK = networkOf({ ranges: BUILT_IN_PRIVATE_RANGES });

/**
 * Loopback plus the given ranges: the built-in private set or the operator's own ranges
 * (INTERNAL_ROUTES_NETWORKS), widened by INTERNAL_ROUTES_EXTRA_NETWORKS.
 */
function networkOf({ ranges }: { ranges: readonly string[] }): BlockList {
  const set = new BlockList();
  set.addSubnet("127.0.0.0", 8, "ipv4");
  set.addAddress("::1", "ipv6");
  for (const entry of ranges) {
    const range = trustedHopRange(entry);
    if (range === void 0) throw new Error(`not an IPv4/IPv6 address or CIDR range: ${entry}`);
    set.addSubnet(range.address, range.bits, range.family);
  }
  return set;
}

export class InternalNetworkGate implements HttpMiddleware {
  /** `enabled: false` is the operator's opt-out (INTERNAL_ROUTES_PRIVATE_NETWORK_ONLY=false). */
  static create({
    enabled,
    logger,
    networks = [],
    extraNetworks = [],
  }: {
    enabled: boolean;
    logger: InternalNetworkLogger;
    /**
     * The only ranges admitted besides loopback, in place of the built-in private set: the
     * ranges the operator's gateway and Langy agent run in (ADR-224).
     */
    networks?: readonly string[];
    /** Further ranges the deployment's own pods use: an IPv6 or non-RFC 1918 pod network. */
    extraNetworks?: readonly string[];
  }): InternalNetworkGate {
    const base = networks.length === 0 ? BUILT_IN_PRIVATE_RANGES : networks;
    const network =
      networks.length === 0 && extraNetworks.length === 0
        ? PRIVATE_NETWORK
        : networkOf({ ranges: [...base, ...extraNetworks] });
    return new InternalNetworkGate(enabled, logger, network);
  }

  private constructor(
    private readonly enabled: boolean,
    private readonly logger: InternalNetworkLogger,
    private readonly network: BlockList,
  ) {}

  handle(exchange: HttpExchange): Response | undefined {
    if (!this.enabled) return void 0;

    const { request, socketAddress } = exchange;
    const path = new URL(request.url).pathname;
    if (!isInternalPath(path)) return void 0;

    const peer = socketAddress ? normalisedAddress(socketAddress) : void 0;
    const reason = refusalReasonOf({ headers: request.headers, peer, network: this.network });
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

/**
 * The raw path, its whole decode, each valid escape run decoded on its own (what the router does
 * when another escape is malformed) and every single ASCII escape decoded.
 */
function spellingsOf(path: string): string[] {
  const spellings = [path, wholeDecoded(path), runsDecoded(path), asciiEscapesDecoded(path)];
  return spellings.map((spelling) => spelling.replace(/\/{2,}/g, "/").toLowerCase());
}

function wholeDecoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function runsDecoded(path: string): string {
  return path.replace(/(?:%[0-9a-f]{2})+/gi, (run) => wholeDecoded(run));
}

function asciiEscapesDecoded(path: string): string {
  return path.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/** Why a call with these headers from this peer is refused, or null when it is admitted. */
export function refusalReasonOf({
  headers,
  peer,
  network = PRIVATE_NETWORK,
}: {
  headers: Headers;
  peer: string | undefined;
  network?: BlockList;
}): InternalNetworkRefusalReason | null {
  if (PROXY_HEADERS.some((name) => headers.has(name))) return "internal_route_via_proxy";
  if (peer === void 0) return "internal_route_unknown_peer";
  if (!isPrivateAddress(peer, network)) return "internal_route_public_peer";
  return null;
}

/** Whether an address sits in a loopback or private range; an unreadable one never does. */
export function isPrivateAddress(address: string, network: BlockList = PRIVATE_NETWORK): boolean {
  const normalised = normalisedAddress(address);
  if (normalised === void 0) return false;
  return network.check(normalised, isIP(normalised) === 6 ? "ipv6" : "ipv4");
}

/** The socket's address as one IPv4 or IPv6 literal; an IPv4-mapped IPv6 address reads as IPv4. */
function normalisedAddress(address: string): string | undefined {
  const trimmed = address.trim().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(trimmed)?.[1];
  const candidate = mapped ?? trimmed.split("%")[0] ?? "";
  return isIP(candidate) === 0 ? void 0 : candidate.toLowerCase();
}
