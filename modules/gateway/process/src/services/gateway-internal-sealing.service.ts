import type { KeyObject } from "node:crypto";

import {
  offersSealingKey,
  parseSealingPublicKey,
  sealingKeyId,
  sealToGateway,
} from "../rules/gateway-internal-sealing.rules.ts";

export const GATEWAY_SEALING_PUBLIC_KEY_ENV = "LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY";

/** Seals the config and Codex refresh answers to the gateway's offered key (ADR-224 decision 7). */
export class GatewayInternalSealingService {
  readonly #publicKey: { raw: Buffer; key: KeyObject } | null;
  readonly #strict: boolean;
  /** The id of the key this control plane seals to; empty when it holds none. */
  readonly keyId: string;

  private constructor(publicKey: { raw: Buffer; key: KeyObject } | null, strict: boolean) {
    this.#publicKey = publicKey;
    this.#strict = strict;
    this.keyId = publicKey ? sealingKeyId(publicKey.raw) : "";
  }

  /** Refuses a malformed key, and strict without a key, naming the variable. */
  static create({
    publicKey,
    strict,
  }: {
    publicKey: string | undefined;
    strict: boolean;
  }): GatewayInternalSealingService {
    const stated = publicKey?.trim() ?? "";
    const parsed = stated === "" ? null : parseSealingPublicKey(stated);
    if (stated !== "" && !parsed) {
      throw new Error(
        `${GATEWAY_SEALING_PUBLIC_KEY_ENV} must be a base64 X25519 public key (32 bytes)`,
      );
    }
    if (strict && !parsed) {
      throw new Error(
        `LW_GATEWAY_INTERNAL_STRICT needs ${GATEWAY_SEALING_PUBLIC_KEY_ENV}: strict refuses every unsealed answer`,
      );
    }

    return new GatewayInternalSealingService(parsed, strict);
  }

  /** Decided before the answer is built, so a refused ask reads and refreshes nothing. */
  admits(offer: string | undefined): "seal" | "plain" | "refuse" {
    const offered = this.#publicKey !== null && offersSealingKey({ offer, keyId: this.keyId });
    if (offered) return "seal";

    return this.#strict ? "refuse" : "plain";
  }

  /** The sealed body for an answer this ask admitted as `seal`. */
  seal({ boundTo, answer }: { boundTo: string; answer: unknown }): { sealed: string } {
    if (!this.#publicKey) throw new Error("no sealing key to seal to");

    return {
      sealed: sealToGateway({
        publicKey: this.#publicKey,
        keyId: this.keyId,
        boundTo,
        plaintext: JSON.stringify(answer),
      }),
    };
  }
}
