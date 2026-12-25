// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * What a failed Accept reports. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryCustomerIoChannel } from "../../channels/memory/memory.customer-io.channel.ts";
import { MemoryNurturingClaimRepository } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { NurturingHeldBackService } from "../nurturing-held-back.service.ts";
import { NurturingSignupAcceptedService } from "../nurturing-signup-accepted.service.ts";
import { NurturingService } from "../nurturing.service.ts";

/** What a store's error can carry: a host, a query and a person's address. */
const RAW = "connect ECONNREFUSED db.internal:5432 WHERE email='jane@example.com'";

async function acceptWhosePersonCannotBeRead() {
  const { logger, lines } = createTestLogger();
  const claims = MemoryNurturingClaimRepository.create();
  await NurturingHeldBackService.create(claims).markPerson({ userId: "user-1" });
  const users = createApiFixture<UserApi>({
    findById: () => Promise.reject(new Error(RAW)),
  });
  const accepted = NurturingSignupAcceptedService.create({
    claims,
    users,
    channel: MemoryCustomerIoChannel.create(),
    holds: createApiFixture<OrganizationApi>({ findHeldSignUps: async () => [] }),
    customerIoFor: ({ channel, users: profiles }) =>
      NurturingService.create({ channel, users: profiles }),
    replay: { replay: () => Promise.reject(new Error("the replay is not reached")) },
    logger,
  });
  const delivery = accepted.deliver({
    signal: {
      kind: "signup_accepted",
      sourceEventId: "user-1",
      tenantId: "user-1",
      occurredAt: 91_000,
      userId: "user-1",
    },
    deliveredClaim: "nurturing:signup_accepted:user-1",
  });
  return { delivery, lines };
}

describe("NurturingSignupAcceptedService.deliver()", () => {
  describe("when a read fails", () => {
    /** @scenario A failed read sends nothing and the acceptance is retried */
    it("logs the failed step, the user's id and the error's class, and no raw message", async () => {
      const { delivery, lines } = await acceptWhosePersonCannotBeRead();
      await delivery.catch(() => void 0);

      const line = lines.findLine("error", "an accepted sign-up was not sent");
      expect(line).toMatchObject({ step: "the person", userId: "user-1", errorType: "Error" });
      expect(JSON.stringify(line)).not.toContain("ECONNREFUSED");
      expect(JSON.stringify(line)).not.toContain("jane@example.com");
    });

    /** @scenario A failed read sends nothing and the acceptance is retried */
    it("fails the job with the step and the error's class only, no message or cause", async () => {
      const { delivery } = await acceptWhosePersonCannotBeRead();

      const error: unknown = await delivery.then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error).toMatchObject({
        message: "could not read the person (Error)",
        step: "the person",
        errorType: "Error",
      });
      expect(error).not.toHaveProperty("cause");
    });
  });
});
