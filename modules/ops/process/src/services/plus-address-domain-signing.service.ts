/**
 * The Ops door to the plus-address allowlist (ADR-221, decision 7): the operator signs one change,
 * the domains as stored, the reason, an issued moment and a one-use nonce; organization claims it.
 * Spec: modules/ops/specs/plus-address-domain-signing.feature
 */
import type { AuthApi, PasskeyAssertionResponse } from "@langwatch/auth-contract";
import {
  type OpsPlusAddressDomainCeremony,
  PlusAddressDomainDecisionExpiredError,
} from "@langwatch/ops-contract";
import {
  canonicalPlusAddressDomain,
  normalisePlusAddressDomain,
  type OrganizationApi,
  type PlusAddressDomainDecision,
  type PlusAddressDomainsChanged,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import {
  drawPlusAddressDomainNonce,
  isPlusAddressDomainDecisionFresh,
  plusAddressDomainChallengeOf,
} from "../rules/plus-address-domain-signing.rules.ts";

type Deps = Readonly<{
  auth: Pick<AuthApi, "passkeyAssertionOptions" | "verifyPasskeyAssertion">;
  organizations: Pick<OrganizationApi, "changePlusAddressDomains">;
  now: () => Instant;
  /** Draws the one-use nonce; tests pin it. */
  nonce?: () => string;
}>;

export class PlusAddressDomainSigningService {
  private constructor(private readonly deps: Deps) {}

  static create(deps: Deps): PlusAddressDomainSigningService {
    return new PlusAddressDomainSigningService(deps);
  }

  /**
   * @throws {PlusAddressDomainInvalidError} and the other name refusals, before any challenge
   */
  async options({
    operatorUserId,
    decision,
  }: {
    operatorUserId: string;
    decision: PlusAddressDomainDecision;
  }): Promise<OpsPlusAddressDomainCeremony> {
    const domains = storedDomainsOf({ decision });
    const issuedAtMs = this.deps.now().epochMilliseconds;
    const nonce = (this.deps.nonce ?? drawPlusAddressDomainNonce)();
    const challenge = plusAddressDomainChallengeOf({
      change: decision.change,
      domains,
      reason: decision.reason || null,
      issuedAtMs,
      nonce,
      operatorUserId,
    });
    const options = await this.deps.auth.passkeyAssertionOptions({
      userId: operatorUserId,
      challenge,
    });
    return { options, issuedAtMs, nonce };
  }

  /**
   * @throws {PlusAddressDomainDecisionExpiredError} past five minutes from the issued moment
   * @throws {PasskeyAssertionRefusedError} when the signature is over anything else
   * @throws {PlusAddressDomainDecisionUsedError} from organization when the nonce was claimed
   */
  async decide({
    operatorUserId,
    decision,
    issuedAtMs,
    nonce,
    assertion,
  }: {
    operatorUserId: string;
    decision: PlusAddressDomainDecision;
    issuedAtMs: number;
    nonce: string;
    assertion: PasskeyAssertionResponse;
  }): Promise<PlusAddressDomainsChanged> {
    if (
      !isPlusAddressDomainDecisionFresh({ issuedAtMs, nowMs: this.deps.now().epochMilliseconds })
    ) {
      throw new PlusAddressDomainDecisionExpiredError();
    }
    const domains = storedDomainsOf({ decision });
    await this.deps.auth.verifyPasskeyAssertion({
      userId: operatorUserId,
      challenge: plusAddressDomainChallengeOf({
        change: decision.change,
        domains,
        reason: decision.reason || null,
        issuedAtMs,
        nonce,
        operatorUserId,
      }),
      response: assertion,
    });
    return this.deps.organizations.changePlusAddressDomains({
      change: decision.change,
      domains,
      reason: decision.reason || null,
      by: { kind: "operator", userId: operatorUserId, nonce },
    });
  }
}

/**
 * Each domain as stored. An allow throws here by the name's own code; a removal takes any listed
 * name, so a domain the name checks came to refuse after it was listed can still be removed.
 */
function storedDomainsOf({ decision }: { decision: PlusAddressDomainDecision }): string[] {
  return decision.domains.map((raw) =>
    decision.change === "allow"
      ? normalisePlusAddressDomain({ raw })
      : canonicalPlusAddressDomain({ raw }),
  );
}
