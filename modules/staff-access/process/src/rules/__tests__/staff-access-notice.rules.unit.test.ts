import { requestWebPushDeliveryCommandSchema } from "@langwatch/notification-contract";
import { STAFF_ACCESS_REQUESTER_NAME_MAX_LENGTH } from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { requestPushOf } from "../staff-access-notice.rules.ts";

const pushOf = (overrides: Partial<Parameters<typeof requestPushOf>[0]> = {}) =>
  requestPushOf({
    ownerUserId: "user_olivia",
    requestId: "sar_1",
    agentName: "laptop agent",
    expiresAt: Temporal.Instant.from("2026-11-02T12:00:00Z"),
    ...overrides,
  });

describe("requestPushOf", () => {
  it("is a push the notification module takes", () => {
    expect(requestWebPushDeliveryCommandSchema.validate(pushOf())).toBe(true);
  });

  it("is still one for the longest name an agent may have", () => {
    expect(
      requestWebPushDeliveryCommandSchema.validate(
        pushOf({ agentName: "a".repeat(STAFF_ACCESS_REQUESTER_NAME_MAX_LENGTH) }),
      ),
    ).toBe(true);
  });

  describe("when the agent's name cannot be read", () => {
    /** @scenario "An agent whose name cannot be read is still announced" */
    it.each([null, "   "])("announces it without a name (%j)", (agentName) => {
      expect(pushOf({ agentName }).message.title).toBe("Your agent asks for access");
    });
  });

  describe("given two requests from one agent", () => {
    /** @scenario "Each request has its own notification" */
    it("tags each on its own and queues each once", () => {
      const first = pushOf({ requestId: "sar_1" });
      const second = pushOf({ requestId: "sar_2" });

      expect(first.message.tag).not.toBe(second.message.tag);
      expect(first.topic).not.toBe(second.topic);
      expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
      expect(pushOf({ requestId: "sar_1" }).idempotencyKey).toBe(first.idempotencyKey);
    });
  });
});
