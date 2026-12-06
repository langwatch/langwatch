import { timingSafeEqual } from "node:crypto";

import type { RestCaller, RestIdentity } from "@langwatch/api/hosting";
import {
  GatewayInternalAuthenticationError,
  GatewayInternalAuthenticationUnavailableError,
  isUsablePreviousGatewaySecret,
} from "@langwatch/gateway-contract";
import {
  GATEWAY_NONCE_HEADER,
  GATEWAY_SIGNATURE_HEADER,
  GATEWAY_SIGNATURE_V2_HEADER,
  GATEWAY_TIMESTAMP_HEADER,
  gatewayInternalSignature,
  gatewayInternalSignatureV2,
} from "@langwatch/process/gateway-internal-signature";
import { nowInstant } from "@langwatch/time";

import type { GatewayInternalNonceRepository } from "../repositories/gateway-internal-nonce.repository.ts";
import { GATEWAY_SIGNATURE_WINDOW_SECONDS } from "../rules/gateway-internal-identity.rules.ts";
import { GatewayAuthDecisionService } from "./gateway-auth-decision.service.ts";

/** Methods Go's transport resends unchanged on a dropped connection: they claim no nonce. */
const RESENT_UNCHANGED = new Set(["GET", "HEAD"]);

/**
 * This family's gate travels with the declaration since a published control
 * plane can't change what a deployed Go gateway demands. HMAC checked before
 * timestamp (avoids a timing channel); an unset secret 500s, never admits all.
 */
export class GatewayInternalIdentityService implements RestIdentity {
  readonly #secret: string | undefined;
  readonly #previousSecret: string | undefined;
  readonly #strict: boolean;
  readonly #nonces: GatewayInternalNonceRepository;
  private constructor(
    secret: string | undefined,
    {
      previousSecret,
      strict,
      nonces,
    }: {
      previousSecret: string | undefined;
      strict: boolean;
      nonces: GatewayInternalNonceRepository;
    },
    private readonly decisions: GatewayAuthDecisionService,
  ) {
    this.#secret = secret;
    this.#previousSecret = previousSecret;
    this.#strict = strict;
    this.#nonces = nonces;
  }
  /**
   * `previousSecret` is also admitted while the secret rotates; unset, blank or under the
   * floor admits `secret` only. `strict` refuses a v1-only signature (ADR-224 decision 9).
   */
  static create({
    secret,
    previousSecret,
    nonces,
    strict = false,
    decisions = GatewayAuthDecisionService.create(),
  }: {
    secret: string | undefined;
    previousSecret?: string | undefined;
    nonces: GatewayInternalNonceRepository;
    strict?: boolean;
    decisions?: GatewayAuthDecisionService;
  }): GatewayInternalIdentityService {
    return new GatewayInternalIdentityService(
      secret,
      {
        previousSecret: isUsablePreviousGatewaySecret(previousSecret) ? previousSecret : undefined,
        strict,
        nonces,
      },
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
    sign,
    presentedSig,
  }: {
    secret: string;
    sign: (candidate: string) => string;
    presentedSig: string;
  }): boolean {
    const presented = Buffer.from(presentedSig);
    const candidates = this.#previousSecret ? [secret, this.#previousSecret] : [secret];
    let matched = false;
    for (const candidate of candidates) {
      const expected = Buffer.from(sign(candidate));
      const equal = expected.length === presented.length && timingSafeEqual(expected, presented);
      matched = matched || equal;
    }
    return matched;
  }
  async identify({
    request,
    rawBody,
  }: {
    request: Request;
    rawBody?: string | Uint8Array;
  }): Promise<RestCaller> {
    const secret = this.#secret;
    if (!secret) {
      this.decisions.record({ request, code: "gateway_internal_secret_missing", status: 500 });
      throw new GatewayInternalAuthenticationUnavailableError();
    }

    const presentedV2 = request.headers.get(GATEWAY_SIGNATURE_V2_HEADER);
    const presentedNonce = request.headers.get(GATEWAY_NONCE_HEADER);
    const presentedSig = request.headers.get(GATEWAY_SIGNATURE_HEADER);
    const presentedTs = request.headers.get(GATEWAY_TIMESTAMP_HEADER);
    const v2 = Boolean(presentedV2 && presentedNonce);
    if (!presentedTs || (!v2 && (!presentedSig || this.#strict))) {
      this.decisions.record({
        request,
        code: "missing_signature",
        status: 401,
        detail: {
          hasSignature: Boolean(presentedSig),
          hasSignatureV2: v2,
          hasTimestamp: Boolean(presentedTs),
        },
      });

      throw new GatewayInternalAuthenticationError(
        "missing_signature",
        "X-LangWatch-Gateway-Signature-V2, X-LangWatch-Gateway-Nonce and X-LangWatch-Gateway-Timestamp are required",
      );
    }

    const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
    const url = new URL(request.url);
    const signed = v2
      ? this.#signedByAnySecret({
          secret,
          presentedSig: presentedV2 ?? "",
          sign: (candidate) =>
            gatewayInternalSignatureV2({
              secret: candidate,
              method: request.method,
              path: url.pathname,
              query: url.search.replace(/^\?/, ""),
              timestamp: presentedTs,
              nonce: presentedNonce ?? "",
              body,
            }),
        })
      : this.#signedByAnySecret({
          secret,
          presentedSig: presentedSig ?? "",
          sign: (candidate) =>
            gatewayInternalSignature({
              secret: candidate,
              method: request.method,
              path: url.pathname,
              timestamp: presentedTs,
              body,
            }),
        });
    if (!signed) {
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

    if (v2 && !RESENT_UNCHANGED.has(request.method)) {
      await this.#claimNonce({ request, nonce: presentedNonce ?? "" });
    }

    return this.#admitted(request);
  }
  /** A nonce seen before refuses; a store that cannot answer admits, the signature still held. */
  async #claimNonce({ request, nonce }: { request: Request; nonce: string }): Promise<void> {
    let first: boolean;
    try {
      first = await this.#nonces.claimOnce({
        nonce,
        ttlSeconds: 2 * GATEWAY_SIGNATURE_WINDOW_SECONDS,
      });
    } catch (error) {
      this.decisions.record({
        request,
        code: "nonce_store_unavailable",
        status: 200,
        detail: { error: error instanceof Error ? error.message : String(error) },
      });
      return;
    }
    if (first) return;

    this.decisions.record({ request, code: "replayed_nonce", status: 401 });
    throw new GatewayInternalAuthenticationError("replayed_nonce", "nonce already used");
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
