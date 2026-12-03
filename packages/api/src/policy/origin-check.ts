/**
 * An optional check that a request carries a header value only the operator's CDN adds.
 * Off unless the mode is log or enforce. Spec: specs/security/origin-check-header.feature
 */
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

import { parseAddress, trustedSet, type AddressedRequest } from "./client-address.ts";

export type OriginCheckMode = "off" | "log" | "enforce";
export type OriginVerdict = "off" | "exempt" | "valid" | "missing" | "wrong";
export type OriginJudgement = Readonly<{ verdict: OriginVerdict; refuse: boolean }>;

export class OriginCheck {
  static create(config: {
    mode: OriginCheckMode;
    header: string;
    secret: string;
    /** Peers (addresses or CIDR ranges) that need no header, judged by the socket alone. */
    exemptAddresses: readonly string[];
  }): OriginCheck {
    return new OriginCheck(config.mode, {
      header: config.header.toLowerCase(),
      secret: Buffer.from(config.secret),
      exempt: trustedSet(config.exemptAddresses),
    });
  }

  readonly header: string;
  readonly #secret: Buffer;
  readonly #exempt: ReturnType<typeof trustedSet>;

  private constructor(
    readonly mode: OriginCheckMode,
    parts: { header: string; secret: Buffer; exempt: ReturnType<typeof trustedSet> },
  ) {
    this.header = parts.header;
    this.#secret = parts.secret;
    this.#exempt = parts.exempt;
  }

  /** Judges one request; only `enforce` refuses. Reads the socket peer, never a forwarded one. */
  judge(request: AddressedRequest): OriginJudgement {
    if (this.mode === "off") return { verdict: "off", refuse: false };

    const verdict = this.#verdict(request);
    const passes = verdict === "exempt" || verdict === "valid";

    return { verdict, refuse: this.mode === "enforce" && !passes };
  }

  #verdict(request: AddressedRequest): OriginVerdict {
    const peer = request.socketAddress ? parseAddress(request.socketAddress) : null;
    const family = peer !== null && isIP(peer) === 6 ? "ipv6" : "ipv4";
    if (peer !== null && this.#exempt?.check(peer, family)) return "exempt";

    const presented = request.header(this.header);
    if (presented === undefined) return "missing";

    const given = Buffer.from(presented);
    // timingSafeEqual needs equal lengths; the secret's length is not itself a secret.
    return given.length === this.#secret.length && timingSafeEqual(given, this.#secret)
      ? "valid"
      : "wrong";
  }
}
