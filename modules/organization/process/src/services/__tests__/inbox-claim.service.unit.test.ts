/**
 * @vitest-environment node
 * Deactivating a refused account (ADR-221 v11): the write and user's fact are two calls, so a
 * retry after the first succeeded still records the fact, and never writes twice.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { InboxClaimService } from "../inbox-claim.service.ts";
import type { PlusAddressPolicyService } from "../plus-address-policy.service.ts";

const AT = Date.UTC(2026, 11, 5, 9);
const TRIAL = "user_trial";

/** The refused account as user holds it; user's fact fails the first time it is asked. */
function setup() {
  let deactivatedAt: Date | null = null;
  let factFailures = 1;
  const deactivated: string[] = [];
  const recorded: string[] = [];
  const profile = (): UserProfile => ({
    id: TRIAL,
    name: null,
    email: "sam+trial@mailbox.example",
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(AT),
    updatedAt: new Date(AT),
    lastLoginAt: null,
    deactivatedAt,
  });
  const claims = InboxClaimService.create({
    policy: createApiFixture<PlusAddressPolicyService>({}, "PlusAddressPolicyService"),
    users: createApiFixture<UserApi>(
      {
        findById: async () => profile(),
        deactivate: async ({ id }) => {
          deactivatedAt = new Date(AT + 1_000);
          deactivated.push(id);
          return profile();
        },
        recordDeactivated: async ({ id }) => {
          if (factFailures > 0) {
            factFailures -= 1;
            throw new Error("user_lifecycle send failed");
          }
          recorded.push(id);
        },
      },
      "UserApi",
    ),
  });
  return { claims, deactivated, recorded };
}

describe("InboxClaimService", () => {
  describe("when the deactivation was written but user's fact failed, and the intent is retried", () => {
    /** @scenario "A replayed created fact changes nothing" */
    it("records user's deactivated fact on the retry, writing the deactivation once", async () => {
      const { claims, deactivated, recorded } = setup();

      await expect(claims.deactivateRefused({ userId: TRIAL })).rejects.toThrow(
        "user_lifecycle send failed",
      );
      await claims.deactivateRefused({ userId: TRIAL });

      expect(deactivated).toEqual([TRIAL]);
      expect(recorded).toEqual([TRIAL]);
    });
  });
});
