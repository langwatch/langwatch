/**
 * What a raw request target may reach, decided before the URL parser folds it: the connect host
 * only the connect routes, and no host a path with dot segments (ADR-225).
 * Spec: specs/security/connect-host-route-scope.feature
 */
import type { IncomingHttpHeaders } from "node:http";
import type { Duplex } from "node:stream";

/** The only paths the connect host serves; the edge maps its `/v1/*` here. */
export const CONNECT_ROUTE_PREFIX = "/api/connect/v1/";

export type RequestTargetRefusal =
  | Readonly<{ status: 400; reason: "dot_segment" }>
  | Readonly<{ status: 404; reason: "outside_connect_routes" }>;

type ScopeLogger = Readonly<{ warn(context: object, message: string): void }>;

/** The parts of a Node request this policy reads. */
export type ScopedRequest = Readonly<{
  method?: string | undefined;
  url?: string | undefined;
  headers: IncomingHttpHeaders;
}>;

type ScopedResponse = Readonly<{
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(): unknown;
}>;

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const STATUS_LINES = { 400: "400 Bad Request", 404: "404 Not Found" } as const;
const ROUTE_WORD = /^[a-z][a-z0-9-]{0,23}$/;

export class RequestTargetScope {
  /** `connectHost` undefined scopes no host; the dot-segment refusal holds either way. */
  static create({
    connectHost,
    logger,
  }: {
    connectHost: string | undefined;
    logger: ScopeLogger;
  }): RequestTargetScope {
    return new RequestTargetScope(hostnameOf(connectHost) ?? undefined, logger);
  }

  private constructor(
    private readonly connectHost: string | undefined,
    private readonly logger: ScopeLogger,
  ) {}

  refusalOf({
    target,
    host,
  }: {
    target: string;
    host: string | undefined;
  }): RequestTargetRefusal | null {
    const read = readTarget(target);
    if (read.raw !== undefined && hasDotSegment(read.raw)) {
      return { status: 400, reason: "dot_segment" };
    }

    if (this.connectHost === undefined) return null;
    const hosts = [hostnameOf(host), read.host];
    // A host the URL parser refuses reaches no route either; scoping it fails closed.
    if (!hosts.includes(this.connectHost) && !hosts.includes(null)) return null;
    if (read.path?.startsWith(CONNECT_ROUTE_PREFIX)) return null;
    return { status: 404, reason: "outside_connect_routes" };
  }

  /** Answers a refused request with its bare status and an empty body; true when it did. */
  refuses({ request, response }: { request: ScopedRequest; response: ScopedResponse }): boolean {
    const refusal = this.#refusalFor(request);
    if (refusal === null) return false;
    response.writeHead(refusal.status, { "Content-Length": "0" });
    response.end();
    return true;
  }

  /** The same for a socket upgrade, answered on the raw socket before any protocol sees it. */
  refusesUpgrade({ request, socket }: { request: ScopedRequest; socket: Duplex }): boolean {
    const refusal = this.#refusalFor(request);
    if (refusal === null) return false;
    // Flushed first, then released: a client that never closes its side holds nothing.
    socket.end(`HTTP/1.1 ${STATUS_LINES[refusal.status]}\r\nConnection: close\r\n\r\n`, () =>
      socket.destroy(),
    );
    return true;
  }

  #refusalFor(request: ScopedRequest): RequestTargetRefusal | null {
    const target = request.url ?? "/";
    const host = request.headers.host;
    const refusal = this.refusalOf({ target, host });
    if (refusal === null) return null;
    this.logger.warn(
      {
        code: refusal.reason,
        status: refusal.status,
        method: request.method,
        host: hostnameOf(host) ?? null,
        path: loggedPath(readTarget(target).path ?? target),
        userAgent: request.headers["user-agent"] ?? null,
        cfRay: request.headers["cf-ray"] ?? null,
      },
      `request target refused: ${refusal.reason}`,
    );
    return refusal;
  }
}

/**
 * Only the first segment, and only when it reads as a route word: anything later may be a token
 * (`/share/<token>`). The `cfRay` field finds the full request at the edge.
 */
function loggedPath(path: string): string {
  const [, first = "", rest] = /^\/?([^/\\]*)(.*)$/s.exec(path) ?? [];
  const shown = first === "" || ROUTE_WORD.test(first) ? first : ":segment";
  return `/${shown}${rest ? "/…" : ""}`;
}

type ReadTarget = Readonly<{
  /** Everything before the query, as sent: what the dot-segment check reads. */
  raw: string | undefined;
  host: string | null | undefined;
  /** The routed path, never the authority (it may carry userinfo), query or fragment. */
  path: string | undefined;
}>;

/** An absolute form is read by the URL parser, as the Node adapter routes it (ADR-225). */
function readTarget(target: string): ReadTarget {
  const scheme = SCHEME.exec(target);
  if (scheme === null) {
    const path = target.startsWith("/") ? target.split(/[?#]/, 1)[0] : undefined;
    return { raw: path, host: undefined, path };
  }
  const raw = target.slice(scheme[0].length).split(/[?#]/, 1)[0];
  try {
    const url = new URL(target);
    return { raw, host: canonicalHost(url), path: url.pathname };
  } catch {
    return { raw, host: null, path: undefined };
  }
}

/**
 * A `.` or `..` segment in any spelling a parser or proxy might fold: every percent-escape decoded
 * again and again, `\` read as `/`, the tabs and newlines a URL parser strips removed. A path
 * still changing after the last pass is encoded deeper than any client sends, and is refused.
 */
function hasDotSegment(path: string): boolean {
  const plain = fullyDecoded(path);
  if (plain === undefined) return true;
  return plain.split(/[/\\]/).some((segment) => segment === "." || segment === "..");
}

const PERCENT_ESCAPE = /%([0-9a-f]{2})/gi;
const MAX_DECODE_PASSES = 16;

/** Each pass is linear; a `%25` run collapses at once, so depth costs passes only when it grows. */
function fullyDecoded(path: string): string | undefined {
  let current = path;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass++) {
    const next = current
      .replace(/[\t\n\r]/g, "")
      .replace(/%(?:25)+/g, "%")
      .replace(PERCENT_ESCAPE, (_escape, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
    if (next === current) return current;
    current = next;
  }
  return undefined;
}

/**
 * A Host header or authority as the URL parser resolves it (userinfo, port and escapes gone, case
 * folded), without a final dot; `null` when it does not parse, so no raw text is ever kept.
 */
function hostnameOf(authority: string | undefined): string | null | undefined {
  if (!authority) return undefined;
  try {
    return canonicalHost(new URL(`http://${authority.trim()}`));
  } catch {
    return null;
  }
}

function canonicalHost(url: URL): string | null {
  return url.hostname.replace(/\.+$/, "") || null;
}
