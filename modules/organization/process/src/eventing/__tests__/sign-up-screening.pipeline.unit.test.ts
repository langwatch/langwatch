import { createTenantId } from "@langwatch/eventing";
/**
 * @vitest-environment node
 *
 * signup_screening: the screened fact holds ids and enums only (ADR-219, §9).
 * @see specs/auth/sign-up-screening.feature
 */
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  signUpScreenedEventDataSchema,
} from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

import { RecordSignUpScreenedCommand } from "../sign-up-screening.commands.ts";
import type { RecordSignUpScreenedCommandData } from "../sign-up-screening.events.ts";
import { buildSignUpScreeningPipeline } from "../sign-up-screening.pipeline.ts";

const SCREENED: RecordSignUpScreenedCommandData = {
  tenantId: "platform",
  screeningId: "screening_1",
  door: "social",
  decision: "unsure",
  decidedBy: "model",
  signalIds: ["random_address"],
  underReview: true,
  occurredAt: Date.UTC(2026, 11, 4, 12),
};

describe("organization's signup_screening pipeline", () => {
  /** @scenario "The screened fact carries ids and enums only" */
  it("records one fact on the screening, with no tenant, address or name in its data", () => {
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: SCREENED,
    });

    expect(event?.type).toBe(SIGN_UP_SCREENED_EVENT_TYPE);
    expect(event?.aggregateId).toBe("screening_1");
    expect(event?.tenantId).toBe("platform");
    expect(Object.keys(event?.data ?? {}).toSorted()).toEqual([
      "decidedBy",
      "decision",
      "door",
      "occurredAt",
      "screeningId",
      "signalIds",
      "underReview",
    ]);
    expect(signUpScreenedEventDataSchema.validate({ ...event?.data, email: "sam@acme.io" })).toBe(
      false,
    );
  });

  it("holds no subscriber yet: the Slack card and the sweep are later slices", () => {
    expect(buildSignUpScreeningPipeline().eventSubscribers.size).toBe(0);
  });
});
