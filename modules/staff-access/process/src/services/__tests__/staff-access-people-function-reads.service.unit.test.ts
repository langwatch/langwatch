/** @see modules/staff-access/specs/staff-access-functions-people.feature */
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { StaffAccessPeopleFunctionReadsService } from "../staff-access-people-function-reads.service.ts";
import { cursorBeforeTheScan, organizationStore, walkPages } from "./support/organization-store.ts";

const AT = Temporal.Instant.from("2026-11-04T10:00:00Z");
const OVER = ["org_0", "org_4", "org_599", "org_1200"];

function seatReads() {
  const store = organizationStore({ count: 1201 });
  const checked = { count: 0 };
  const reads = StaffAccessPeopleFunctionReadsService.create({
    organizations: createApiFixture<OrganizationApi>({
      listAllIds: store.listAllIds,
      countMemberSeats: async ({ organizationId }) => {
        checked.count += 1;
        const fullMembers = OVER.includes(organizationId) ? 3 : 0;
        return { fullMembers, liteMembers: 0 } as never;
      },
    }),
    users: createApiFixture<UserApi>({}),
    entitlements: createApiFixture<EntitlementApi>({
      getActivePlan: async () =>
        ({ type: "GROWTH", maxMembers: 2, maxMembersLite: 2, overPlan: null }) as never,
    }),
  }).reads;
  return { reads, checked };
}

describe("the people ops function reads", () => {
  describe("when the install holds more organizations than one call checks", () => {
    /** @scenario "orgs.seat_overage checks at most 500 organizations a call and pages through every one" */
    it("checks at most 500 a call and answers each organization over its cap once, in store order", async () => {
      const { reads, checked } = seatReads();

      const { rows, checksPerCall } = await walkPages({
        checked,
        read: (cursor) =>
          reads["orgs.seat_overage"]({
            input: { limit: 1, ...(cursor === undefined ? {} : { cursor }) },
            organizationId: "",
            at: AT,
          }),
      });

      expect(Math.max(...checksPerCall)).toBeLessThanOrEqual(500);
      expect(rows.map((row) => row.organizationId)).toEqual(OVER);
    });
  });

  describe("when the agent reads on with a cursor handed out before the scan was bounded", () => {
    /** @scenario "orgs.seat_overage refuses a cursor handed out before scans were bounded" */
    it("refuses it as a bad cursor", async () => {
      const { reads } = seatReads();

      await expect(
        reads["orgs.seat_overage"]({
          input: { cursor: cursorBeforeTheScan({ name: "orgs.seat_overage", key: "org_0" }) },
          organizationId: "",
          at: AT,
        }),
      ).rejects.toMatchObject({ code: "staff_function_bad_cursor" });
    });
  });
});
