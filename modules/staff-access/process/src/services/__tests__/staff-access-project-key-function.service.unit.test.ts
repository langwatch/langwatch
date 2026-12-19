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

function serviceWith({
  now,
  mints,
  revoked = [],
  attach = async () => undefined,
}: {
  now: Instant | (() => Instant);
  mints: unknown[];
  revoked?: string[];
  attach?: () => Promise<void>;
}) {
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
      revokeSystemManagedKey: async ({ apiKeyId }) => {
        revoked.push(apiKeyId);
        return true;
      },
    }),
    requests: { attachProjectApiKey: attach },
    now: typeof now === "function" ? now : () => now,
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

  describe("when the key was minted but the call cannot finish", () => {
    /** @scenario "project.temporary_api_key retires a key it minted but could not hand over" */
    it("revokes the key when recording it on the session fails", async () => {
      const revoked: string[] = [];
      const service = serviceWith({
        now: AT,
        mints: [],
        revoked,
        attach: async () => {
          throw new Error("store unavailable");
        },
      });

      await expect(ask({ service, call: callOf({}) })).rejects.toThrow("store unavailable");
      expect(revoked).toEqual(["key_1"]);
    });

    /** @scenario "project.temporary_api_key retires a key it minted but could not hand over" */
    it("revokes the key and answers staff_access_expired when access ended during the mint", async () => {
      const revoked: string[] = [];
      const clock = [AT, ENDS];
      const service = serviceWith({ now: () => clock.shift() ?? ENDS, mints: [], revoked });

      await expect(ask({ service, call: callOf({}) })).rejects.toMatchObject({
        code: "staff_access_expired",
      });
      expect(revoked).toEqual(["key_1"]);
    });
  });
});
