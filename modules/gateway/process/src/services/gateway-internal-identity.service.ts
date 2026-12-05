import { timingSafeEqual } from "node:crypto";

import type { RestCaller, RestIdentity } from "@langwatch/api/hosting";
import {
  GatewayInternalAuthenticationError,
  GatewayInternalAuthenticationUnavailableError,
  isUsablePreviousGatewaySecret,
} from "@langwatch/gateway-contract";
import {
  GATEWAY_SIGNATURE_HEADER,
  GATEWAY_TIMESTAMP_HEADER,
  gatewayInternalSignature,
} from "@langwatch/process/gateway-internal-signature";
import { nowInstant } from "@langwatch/time";

import { GATEWAY_SIGNATURE_WINDOW_SECONDS } from "../rules/gateway-internal-identity.rules.ts";
import { GatewayAuthDecisionService } from "./gateway-auth-decision.service.ts";

/**
 * This family's gate travels with the declaration since a published control
 * plane can't change what a deployed Go gateway demands. HMAC checked before
 * timestamp (avoids a timing channel); an unset secret 500s, never admits all.
 */
export class GatewayInternalIdentityService implements RestIdentity {
  readonly #secret: string | undefined;
  readonly #previousSecret: string | undefined;
  private constructor(
    secret: string | undefined,
    previousSecret: string | undefined,
    private readonly decisions: GatewayAuthDecisionService,
  ) {
    this.#secret = secret;
    this.#previousSecret = previousSecret;
  }
  /**
   * `previousSecret` is also admitted while the secret rotates; unset, blank or under the
   * floor admits `secret` only.
   */
  static create({
    secret,
    previousSecret,
    decisions = GatewayAuthDecisionService.create(),
  }: {
    secret: string | undefined;
    previousSecret?: string | undefined;
    decisions?: GatewayAuthDecisionService;
  }): GatewayInternalIdentityService {
    return new GatewayInternalIdentityService(
      secret,
      isUsablePreviousGatewaySecret(previousSecret) ? previousSecret : undefined,
      decisions,
    );
  }
  authenticate(): never {
    throw new GatewayInternalAuthenticationError(
      "invalid_signature",
      "A gateway request requires its signed internal door",
    );
  }
  /** Every candidate is checked, so the timing does not tell which one matched. */
  #signedByAnySecret({
    secret,
    signed,
    presentedSig,
  }: {
    secret: string;
    signed: { method: string; path: string; timestamp: string; body: string };
    presentedSig: string;
  }): boolean {
    const presented = Buffer.from(presentedSig);
    const candidates = this.#previousSecret ? [secret, this.#previousSecret] : [secret];
    let matched = false;
    for (const candidate of candidates) {
      const expected = Buffer.from(gatewayInternalSignature({ secret: candidate, ...signed }));
      const equal = expected.length === presented.length && timingSafeEqual(expected, presented);
      matched = matched || equal;
    }
    return matched;
  }
  identify({ request, rawBody }: { request: Request; rawBody?: string | Uint8Array }): RestCaller {
    const secret = this.#secret;
    if (!secret) {
      this.decisions.record({ request, code: "gateway_internal_secret_missing", status: 500 });
      throw new GatewayInternalAuthenticationUnavailableError();
    }

    const presentedSig = request.headers.get(GATEWAY_SIGNATURE_HEADER);
    const presentedTs = request.headers.get(GATEWAY_TIMESTAMP_HEADER);
    if (!presentedSig || !presentedTs) {
      this.decisions.record({
        request,
        code: "missing_signature",
        status: 401,
        detail: {
          hasSignature: Boolean(presentedSig),
          hasTimestamp: Boolean(presentedTs),
        },
      });

      throw new GatewayInternalAuthenticationError(
        "missing_signature",
        "X-LangWatch-Gateway-Signature and X-LangWatch-Gateway-Timestamp are required",
      );
    }

    const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
    const signed = {
      method: request.method,
      path: new URL(request.url).pathname,
      timestamp: presentedTs,
      body,
    };
    if (!this.#signedByAnySecret({ secret, signed, presentedSig })) {
      this.decisions.record({ request, code: "invalid_signature", status: 401 });

      throw new GatewayInternalAuthenticationError("invalid_signature", "signature mismatch");
    }

    const ts = Number.parseInt(presentedTs, 10);
    if (!Number.isFinite(ts)) {
      this.decisions.record({
        request,
        code: "invalid_timestamp",
        status: 401,
        detail: { presentedTs },
      });

      throw new GatewayInternalAuthenticationError(
        "invalid_timestamp",
        "X-LangWatch-Gateway-Timestamp must be unix seconds",
      );
    }

    const now = Math.floor(nowInstant().epochMilliseconds / 1000);
    if (Math.abs(now - ts) > GATEWAY_SIGNATURE_WINDOW_SECONDS) {
      this.decisions.record({
        request,
        code: "timestamp_out_of_window",
        status: 401,
        detail: { driftSeconds: now - ts },
      });

      throw new GatewayInternalAuthenticationError(
        "timestamp_out_of_window",
        `timestamp drift > ${GATEWAY_SIGNATURE_WINDOW_SECONDS}s`,
      );
    }

    return this.#admitted(request);
  }
  /** The gateway's caller, naming the node it declared; the admission leaves a log line. */
  #admitted(request: Request): RestCaller {
    this.decisions.admitted({ request });
    const node = request.headers.get("X-LangWatch-Gateway-Node")?.trim();
    return {
      actor: null,
      scope: null,
      internal: {
        type: "internalSecret",
        secretName: "gateway-internal",
        ...(node ? { callerNode: node } : {}),
      },
    };
  }
}
