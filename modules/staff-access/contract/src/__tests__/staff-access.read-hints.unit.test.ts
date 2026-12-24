/**
 * The agents page follows its operator's requests through a read hint, never a timer.
 * Spec: modules/staff-access/specs/staff-access-pages.feature
 */
import { describe, expect, it } from "vitest";

import { STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE } from "../staff-access.events.ts";
import { staffAccessTrpc } from "../staff-access.trpc.ts";

describe("the staff access overview", () => {
  /** @scenario "The agents page goes stale when a request changes" */
  it("goes stale when one of its operator's requests changes", () => {
    expect(staffAccessTrpc.members.overview.invalidatedBy).toEqual([
      STAFF_ACCESS_REQUEST_CHANGED_EVENT_TYPE,
    ]);
  });
});
