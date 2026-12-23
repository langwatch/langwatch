/**
 * The Ops door to the plus-address allowlist: a passkey over exactly one change, a server-issued
 * moment and a one-use nonce (ADR-221, decision 7).
 * Spec: modules/ops/specs/plus-address-domain-signing.feature
 */
import {
  type AuthApi,
  PasskeyAssertionRefusedError,
  type PasskeyAssertionResponse,
} from "@langwatch/auth-contract";
import type { OrganizationApi, PlusAddressDomainDecision } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { PlusAddressDomainSigningService } from "../plus-address-domain-signing.service.ts";

const OLIVIA = "user_olivia";
const ISSUED = Temporal.Instant.from("2026-12-04T10:00:00.000Z");
const ALLOW_A: PlusAddressDomainDecision = {
  change: "allow",
  domains: ["a.example"],
  reason: "Team testing",
};

/** A passkey that "signs" by echoing the challenge it was shown; verify compares the two. */
function signed(challenge: string): PasskeyAssertionResponse {
  return {
    id: "credential",
    rawId: "credential",
    type: "public-key",
    response: { clientDataJSON: "e30", authenticatorData: "AA", signature: challenge },
    clientExtensionResults: {},
  };
}

function doorOf({ nowMs = () => ISSUED.epochMilliseconds }: { nowMs?: () => number } = {}) {
  const passkeyAssertionOptions = vi.fn<AuthApi["passkeyAssertionOptions"]>(
    async ({ challenge }) => ({
      challenge,
      rpId: "localhost",
      timeout: 60_000,
      userVerification: "required",
      allowCredentials: [],
    }),
  );
  const changePlusAddressDomains = vi.fn<OrganizationApi["changePlusAddressDomains"]>(
    async ({ change, domains }) => ({ change, changed: [...domains], unchanged: [] }),
  );
  const door = PlusAddressDomainSigningService.create({
    auth: createApiFixture<AuthApi>({
      passkeyAssertionOptions,
      verifyPasskeyAssertion: async ({ challenge, response }) => {
        if (response.response.signature !== challenge) {
          throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
        }
        return { credentialId: response.id };
      },
    }),
    organizations: createApiFixture<OrganizationApi>({ changePlusAddressDomains }),
    now: () => Temporal.Instant.fromEpochMilliseconds(nowMs()),
  });
  return { door, passkeyAssertionOptions, changePlusAddressDomains };
}

describe("PlusAddressDomainSigningService", () => {
  /** @scenario "An operator's signed allow reaches organization with its nonce" */
  it("hands a signed allow to organization as the operator, stored form, with the nonce", async () => {
    const { door, changePlusAddressDomains } = doorOf();
    const decision: PlusAddressDomainDecision = {
      change: "allow",
      domains: ["Acme-Labs.example"],
      reason: "Team testing",
    };
    const ceremony = await door.options({ operatorUserId: OLIVIA, decision });

    const changed = await door.decide({
      operatorUserId: OLIVIA,
      decision,
      issuedAtMs: ceremony.issuedAtMs,
      nonce: ceremony.nonce,
      assertion: signed(ceremony.options.challenge),
    });

    expect(ceremony.nonce).not.toBe("");
    expect(changePlusAddressDomains).toHaveBeenCalledOnce();
    expect(changePlusAddressDomains).toHaveBeenCalledWith({
      change: "allow",
      domains: ["acme-labs.example"],
      reason: "Team testing",
      by: { kind: "operator", userId: OLIVIA, nonce: ceremony.nonce },
    });
    expect(changed).toEqual({ change: "allow", changed: ["acme-labs.example"], unchanged: [] });
  });

  /** @scenario "A signature over another change is refused" */
  it("refuses a signature over another domain, change, reason or nonce", async () => {
    const { door, changePlusAddressDomains } = doorOf();
    const ceremony = await door.options({ operatorUserId: OLIVIA, decision: ALLOW_A });

    const tampered: [PlusAddressDomainDecision, string][] = [
      [{ ...ALLOW_A, domains: ["b.example"] }, ceremony.nonce],
      [{ ...ALLOW_A, change: "remove" }, ceremony.nonce],
      [{ ...ALLOW_A, reason: "Something else" }, ceremony.nonce],
      [ALLOW_A, "another-nonce"],
    ];
    for (const [decision, nonce] of tampered) {
      await expect(
        door.decide({
          operatorUserId: OLIVIA,
          decision,
          issuedAtMs: ceremony.issuedAtMs,
          nonce,
          assertion: signed(ceremony.options.challenge),
        }),
      ).rejects.toMatchObject({ code: "passkey_assertion_refused" });
    }
    expect(changePlusAddressDomains).not.toHaveBeenCalled();
  });

  /** @scenario "A signed change is refused after five minutes" */
  it("refuses a change signed six minutes ago without asking organization", async () => {
    let nowMs = ISSUED.epochMilliseconds;
    const { door, changePlusAddressDomains } = doorOf({ nowMs: () => nowMs });
    const ceremony = await door.options({ operatorUserId: OLIVIA, decision: ALLOW_A });
    nowMs += 6 * 60 * 1000;

    await expect(
      door.decide({
        operatorUserId: OLIVIA,
        decision: ALLOW_A,
        issuedAtMs: ceremony.issuedAtMs,
        nonce: ceremony.nonce,
        assertion: signed(ceremony.options.challenge),
      }),
    ).rejects.toMatchObject({ code: "plus_address_domain_decision_expired" });
    expect(changePlusAddressDomains).not.toHaveBeenCalled();
  });

  /** @scenario "A name the change would refuse is refused before the passkey is asked" */
  it("refuses a bare suffix or a mail provider by its own code and issues no challenge", async () => {
    const { door, passkeyAssertionOptions } = doorOf();

    await expect(
      door.options({ operatorUserId: OLIVIA, decision: { change: "allow", domains: ["com"] } }),
    ).rejects.toMatchObject({ code: "plus_address_domain_bare_suffix" });
    await expect(
      door.options({
        operatorUserId: OLIVIA,
        decision: { change: "allow", domains: ["gmail.com"] },
      }),
    ).rejects.toMatchObject({ code: "plus_address_domain_mail_provider" });
    expect(passkeyAssertionOptions).not.toHaveBeenCalled();
  });

  /** @scenario "A listed domain the name checks now refuse can still be removed" */
  it("signs the removal of a listed mail provider and hands it over as stored", async () => {
    const { door, changePlusAddressDomains } = doorOf();
    const decision: PlusAddressDomainDecision = { change: "remove", domains: ["Gmail.com"] };
    const ceremony = await door.options({ operatorUserId: OLIVIA, decision });

    await door.decide({
      operatorUserId: OLIVIA,
      decision,
      issuedAtMs: ceremony.issuedAtMs,
      nonce: ceremony.nonce,
      assertion: signed(ceremony.options.challenge),
    });

    expect(changePlusAddressDomains).toHaveBeenCalledWith({
      change: "remove",
      domains: ["gmail.com"],
      reason: null,
      by: { kind: "operator", userId: OLIVIA, nonce: ceremony.nonce },
    });
  });
});
