/**
 * @vitest-environment node
 * A public PII call's refusals and the cost of an answer it could not use.
 * Specs: specs/pii-checks-need-a-payer.feature, specs/pii-model-financing.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { PiiCheckCover } from "../pii-check-payer.service.ts";
import { PiiGatewayCallService } from "../pii-gateway-call.service.ts";
import type { PiiRedactionPayerService } from "../pii-redaction-payer.service.ts";
import type { PiiRedactionAnsweredCall } from "../pii-redaction-spend.service.ts";

const CALL = {
  organizationId: "organization-1",
  projectId: "project-1",
  text: "Reach me at ana@example.com any weekday.",
  entities: undefined,
  requestKey: "1",
};

/** A gateway over one cover, a payer that cannot be read and a model that answers `answer`. */
function gatewayOver({
  cover,
  answer,
  paymentOf = () => Promise.reject(new Error("billing is down")),
}: {
  cover: PiiCheckCover;
  answer: unknown;
  paymentOf?: PiiRedactionPayerService["paymentOf"];
}) {
  const unused: PiiRedactionAnsweredCall[] = [];
  const outcomes: string[] = [];
  const service = PiiGatewayCallService.create({
    model: { answer: async () => ({ findings: answer, anonymized: undefined }) },
    acceptance: { isAccepted: async () => true },
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
    selfHosted: false,
    payers: { paymentOf },
    allowance: { capOf: async () => "uncapped" },
    checkPayers: { coverOf: async () => cover },
    outcomes: { record: ({ outcome }) => void outcomes.push(outcome) },
    spend: {
      record: () => Promise.reject(new Error("an answer that cannot be read is not recorded")),
      countUnusedAnswer: (call) => void unused.push(call),
    },
    now: () => 0,
  });
  return { service, unused, outcomes };
}

describe("PiiGatewayCallService", () => {
  describe("given LangWatch pays for the call", () => {
    /** @scenario "A model answer that could not be used still counts towards the cap" */
    it("counts the cost of an answer it cannot read, once, as an unpriced call", async () => {
      const { service, unused, outcomes } = gatewayOver({
        cover: { kind: "langwatch", exempt: true },
        answer: "not a list",
      });

      await expect(service.detect(CALL)).rejects.toMatchObject({
        code: "hosted_service_unavailable",
      });
      expect(outcomes).toEqual(["error"]);
      expect(unused).toMatchObject([
        { organizationId: "organization-1", texts: [CALL.text], priced: false, use: "gateway" },
      ]);
    });
  });

  describe("given an accepted price no bill can charge", () => {
    /** @scenario "With the release flag a check needs an accepted price that can be charged" */
    it("answers 402, not a retry, when the credits cannot be read", async () => {
      const { service, outcomes } = gatewayOver({
        cover: { kind: "unpaid", reason: "not_chargeable" },
        answer: [],
      });

      await expect(service.detect(CALL)).rejects.toMatchObject({
        code: "pii_checks_not_paid",
        httpStatus: 402,
        meta: { reason: "not_chargeable" },
      });
      expect(outcomes).toEqual(["not_chargeable"]);
    });

    /** @scenario "A call whose credits ran out is told to buy more" */
    it("answers pii_credits_required where credits are released and spent", async () => {
      const { service, outcomes } = gatewayOver({
        cover: { kind: "unpaid", reason: "not_chargeable" },
        answer: [],
        paymentOf: async () => ({ kind: "unpaid", payer: "none", firstInAMinute: false }),
      });

      await expect(service.detect(CALL)).rejects.toMatchObject({
        code: "pii_credits_required",
        httpStatus: 402,
      });
      expect(outcomes).toEqual(["not_chargeable"]);
    });
  });
});
