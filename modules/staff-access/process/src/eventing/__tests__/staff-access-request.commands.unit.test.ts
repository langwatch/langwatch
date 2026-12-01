/**
 * @vitest-environment node
 * @see modules/staff-access/specs/staff-access-pages.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE } from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

import { RecordStaffAccessRequestChangedCommand } from "../staff-access-request.commands.ts";

function record(change: "requested" | "approved", occurredAt = 1_000) {
  const [event] = new RecordStaffAccessRequestChangedCommand().handle({
    tenantId: createTenantId("user_olivia"),
    aggregateId: "sar_1",
    type: "record",
    data: { tenantId: "user_olivia", requestId: "sar_1", change, occurredAt },
  });
  if (!event) throw new Error("the command recorded no event");
  return event;
}

describe("RecordStaffAccessRequestChangedCommand", () => {
  /** @scenario "Each step of a request is recorded once, for its owner" */
  it("records the step under the owner and the request", () => {
    expect(record("requested")).toMatchObject({
      type: STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE,
      tenantId: "user_olivia",
      aggregateId: "sar_1",
      data: { requestId: "sar_1", change: "requested", occurredAt: 1_000 },
    });
  });

  it("keys a step sent twice alike, and another step apart", () => {
    expect(record("requested", 2_000).idempotencyKey).toBe(record("requested").idempotencyKey);
    expect(record("approved").idempotencyKey).not.toBe(record("requested").idempotencyKey);
  });
});
