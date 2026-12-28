/**
 * @vitest-environment node
 * The seat new directory members land on, stored with the organization's settings.
 * @see specs/licensing/seat-limit-at-provisioning.feature
 */
import { nowInstant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemoryOrganizationRepository } from "../../repositories/memory/memory.organization.repository.ts";
import { OrganizationSettingsService } from "../organization-settings.service.ts";

let database: MemoryOrganizationDatabase;
let service: OrganizationSettingsService;

beforeEach(() => {
  database = MemoryOrganizationDatabase.create();
  const now = nowInstant();
  database.organizations.set("org-1", {
    id: "org-1",
    name: "ACME",
    slug: "acme",
    supportContact: null,
    presenceEnabled: true,
    traceSharingEnabled: true,
    primaryIntent: null,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    stripeCustomerId: null,
    createdAt: now,
    updatedAt: now,
  });
  service = OrganizationSettingsService.create({
    repository: MemoryOrganizationRepository.create({ memory: database }),
  });
});

describe("the seat for new directory members", () => {
  describe("given an organization that never chose one", () => {
    /** @scenario "The directory seat defaults to Full" */
    it("reads Full", async () => {
      const settings = await service.getSettings({ organizationId: "org-1" });

      expect(settings.directorySeat).toBe("FULL");
    });
  });

  describe("when an admin chooses Lite", () => {
    it("reads Lite back and leaves the other settings as they were", async () => {
      await service.updateSettings({ organizationId: "org-1", directorySeat: "LITE" }, null);

      const settings = await service.getSettings({ organizationId: "org-1" });
      expect(settings.directorySeat).toBe("LITE");
      expect(settings.traceSharingEnabled).toBe(true);
    });
  });

  describe("when a caller sends a seat that does not exist", () => {
    it("refuses it and keeps the stored seat", async () => {
      await expect(
        service.updateSettings(
          // @ts-expect-error an unknown seat is what the refusal is about
          { organizationId: "org-1", directorySeat: "ADMIN" },
          null,
        ),
      ).rejects.toMatchObject({ name: "ZodError" });

      const settings = await service.getSettings({ organizationId: "org-1" });
      expect(settings.directorySeat).toBe("FULL");
    });
  });
});
