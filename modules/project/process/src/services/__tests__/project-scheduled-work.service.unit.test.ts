/** @see modules/project/specs/scheduled-work.feature */
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ProjectScheduledWorkService } from "../project-scheduled-work.service.ts";

const PROJECT = "project-1";
const ORGANIZATION = "organization-1";

function harness({ stands = true }: { stands?: boolean | Error } = {}) {
  const getStanding = vi.fn<AuthzApi["getStanding"]>(async () => {
    if (stands instanceof Error) throw stands;
    return { person: true, organization: stands };
  });
  const service = ProjectScheduledWorkService.create({
    projects: {
      findOrganizationId: async (projectId) => (projectId === PROJECT ? ORGANIZATION : undefined),
    },
    authorization: createApiFixture<AuthzApi>({ getStanding }),
  });
  return { service, getStanding };
}

describe("ProjectScheduledWorkService", () => {
  describe("when somebody in the project's organisation stands", () => {
    /** @scenario "Scheduled work runs while somebody in the organisation stands" */
    it("lets the schedule run, asking for the organisation alone", async () => {
      const { service, getStanding } = harness();

      await expect(service.mayRun({ projectId: PROJECT })).resolves.toBe(true);
      expect(getStanding).toHaveBeenCalledWith({ organizationId: ORGANIZATION, userId: null });
    });
  });

  describe("when nobody in the project's organisation stands", () => {
    /** @scenario "Scheduled work stops when nobody in the organisation stands" */
    it("stops the schedule", async () => {
      const { service } = harness({ stands: false });

      await expect(service.mayRun({ projectId: PROJECT })).resolves.toBe(false);
    });
  });

  describe("when no project has the id", () => {
    /** @scenario "Scheduled work never runs for a project that does not exist" */
    it("stops the schedule without reading a standing", async () => {
      const { service, getStanding } = harness();

      await expect(service.mayRun({ projectId: "project-unknown" })).resolves.toBe(false);
      expect(getStanding).not.toHaveBeenCalled();
    });
  });

  describe("when the standing cannot be read", () => {
    /** @scenario "Scheduled work waits when the standing cannot be read" */
    it("throws the read's failure", async () => {
      const unreadable = new Error("standing unreadable");
      const { service } = harness({ stands: unreadable });

      await expect(service.mayRun({ projectId: PROJECT })).rejects.toBe(unreadable);
    });
  });
});
