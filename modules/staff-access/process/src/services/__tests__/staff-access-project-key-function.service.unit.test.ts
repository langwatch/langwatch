/**
 * @see modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type Instant, Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { StaffAccessProjectKeyFunctionService } from "../staff-access-project-key-function.service.ts";

const AT = Temporal.Instant.from("2026-12-19T10:00:00Z");
const ENDS = Temporal.Instant.from("2026-12-19T10:45:00Z");

type Call = Parameters<
  StaffAccessProjectKeyFunctionService["reads"]["project.temporary_api_key"]
>[0]["call"];

function serviceWith({ now, mints }: { now: Instant; mints: unknown[] }) {
  return StaffAccessProjectKeyFunctionService.create({
    projects: createApiFixture<ProjectApi>({
      findIdentity: async (id: string) => ({
        id,
        name: "Agent",
        slug: "agent",
        teamId: "team_1",
        organizationId: "org_1",
        isPersonal: false,
        ownerUserId: null,
        kind: "application",
      }),
      listIdsByOrganization: async () => ["project_1"],
    }),
    apiKeys: createApiFixture<ApiKeyApi>({
      mintStaffProjectKey: async (input) => {
        mints.push(input);
        return { token: "sk-lw-x", apiKeyId: "key_1" };
      },
    }),
    requests: { attachProjectApiKey: async () => undefined },
    now: () => now,
  });
}

function callOf(overrides: Partial<Call>): Call {
  return {
    requestId: "staffreq_1",
    approverUserId: "user_olivia",
    eventId: "staffevent_1",
    scopes: ["org:support", "org:content"],
    spendApproved: true,
    accessExpiresAt: ENDS,
    isSessionLive: async () => true,
    ...overrides,
  };
}

const ask = ({ service, call }: { service: StaffAccessProjectKeyFunctionService; call: Call }) =>
  service.reads["project.temporary_api_key"]({
    input: { projectId: "project_1" },
    organizationId: "org_1",
    at: AT,
    call,
  });

describe("StaffAccessProjectKeyFunctionService", () => {
  describe("when the session is revoked after the call began", () => {
    /** @scenario "project.temporary_api_key mints nothing once the session was revoked during the call" */
    it("refuses with staff_access_revoked and mints nothing", async () => {
      const mints: unknown[] = [];
      const service = serviceWith({ now: AT, mints });

      await expect(
        ask({ service, call: callOf({ isSessionLive: async () => false }) }),
      ).rejects.toMatchObject({ code: "staff_access_revoked" });
      expect(mints).toEqual([]);
    });
  });

  describe("when the session's access has already ended or has no end", () => {
    /** @scenario "project.temporary_api_key mints nothing once the session's access ended" */
    it("refuses with staff_access_expired and mints nothing", async () => {
      const mints: unknown[] = [];
      const service = serviceWith({ now: AT, mints });

      for (const accessExpiresAt of [AT, null]) {
        await expect(ask({ service, call: callOf({ accessExpiresAt }) })).rejects.toMatchObject({
          code: "staff_access_expired",
        });
      }
      expect(mints).toEqual([]);
    });
  });

  describe("when the session's access ends during the lookups", () => {
    /** @scenario "project.temporary_api_key mints nothing once the session's access ended" */
    it("refuses with staff_access_expired and mints nothing", async () => {
      const mints: unknown[] = [];
      const service = serviceWith({ now: ENDS, mints });

      await expect(ask({ service, call: callOf({}) })).rejects.toMatchObject({
        code: "staff_access_expired",
      });
      expect(mints).toEqual([]);
    });
  });
});
