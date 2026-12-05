import { ClientAddress } from "@langwatch/api/policy";
import { createLogger, type Logger } from "@langwatch/observability";

type GatewayAuthDecision = {
  request: Request | string | undefined;
  code: string;
  status: number;
  detail?: Record<string, unknown>;
};

/** The header a gateway names its own node in; self-declared, so a lead and never a proof. */
const GATEWAY_NODE_HEADER = "X-LangWatch-Gateway-Node";

/**
 * Records every gateway-internal authentication decision on the process logger: a refusal at
 * warn (a paging alert reads these), an admitted call at info, each with where it came from.
 */
export class GatewayAuthDecisionService {
  private constructor(private readonly logger: Logger) {}

  static create({ logger }: { logger?: Logger } = {}): GatewayAuthDecisionService {
    return new GatewayAuthDecisionService(logger ?? createLogger("langwatch:gateway-internal"));
  }

  record({ request, code, status, detail }: GatewayAuthDecision): void {
    this.logger.warn(
      { code, status, ...callerOf(request), ...detail },
      `gateway-internal auth: ${code}`,
    );
  }

  /** One signed call the door let in, so every internal call leaves a line. */
  admitted({ request }: { request: Request }): void {
    this.logger.info(
      { code: "admitted", status: 200, method: request.method, ...callerOf(request) },
      "gateway-internal auth: admitted",
    );
  }
}

/** Where a call came from, as far as the request tells: path, node, address and edge headers. */
function callerOf(request: Request | string | undefined): Record<string, unknown> {
  if (!(request instanceof Request)) {
    return { path: "/api/internal/gateway/resolve-key", gatewayNodeId: request ?? null };
  }

  const header = (name: string) => request.headers.get(name);
  // Raw addresses on purpose: naming the caller is the point of this line (ADR-224).
  return {
    path: new URL(request.url).pathname,
    gatewayNodeId: header(GATEWAY_NODE_HEADER),
    clientAddress: ClientAddress.resolvedFor(request) ?? null,
    userAgent: header("user-agent"),
    cfRay: header("cf-ray"),
    cfConnectingIp: header("cf-connecting-ip"),
    forwardedFor: header("x-forwarded-for"),
  };
}
