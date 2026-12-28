/**
 * Where a new organization starts in ClickHouse, through the door every sign-up takes and over
 * the memory stores.
 * @see modules/organization/specs/organization-placement.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemoryPlacementPreparationRepository } from "../../repositories/memory/memory.placement-preparation.repository.ts";
import { MemoryPlacementRepository } from "../../repositories/memory/memory.placement.repository.ts";
import { PlacementRepository } from "../../repositories/placement.repository.ts";
import { OrganizationPlacementService } from "../organization-placement.service.ts";
import { OrganizationProvisioningService } from "../organization-provisioning.service.ts";

const WARN = 40;

class UnreadablePlacements extends PlacementRepository {
  findPlacementIds(): readonly string[] {
    throw new Error("the routes cannot be read");
  }
}

/** Provisioning on a deployment with these placements, where the switch answers `readSwitch`. */
function deployment({
  placements = MemoryPlacementRepository.create(),
  prepared = ["placement_free1"],
  readSwitch,
}: {
  placements?: PlacementRepository;
  /** The placements the move task has prepared. */
  prepared?: readonly string[];
  readSwitch: () => Promise<boolean>;
}) {
  const memory = MemoryOrganizationDatabase.create();
  const { logger, lines } = createTestLogger();
  const asked: unknown[] = [];
  const service = OrganizationProvisioningService.create({
    repository: MemoryOrganizationMembershipRepository.create({ memory }),
    creations: { created: async () => undefined, reportError: () => undefined },
    testArrivals: { standingFor: async () => ({ testing: false }) },
    memberNotices: { memberRemoved: async () => undefined },
    placement: OrganizationPlacementService.create({
      placements,
      preparations: MemoryPlacementPreparationRepository.create({ placementIds: prepared }),
      flags: createApiFixture<FeatureFlagApi>({
        isEnabled: (key, target) => {
          asked.push({ key, target });
          return readSwitch();
        },
      }),
      logger,
    }),
  });
  const labelOf = (organizationId: string) =>
    memory.organizations.get(organizationId)?.privateClickHouseLabel;
  /** The label stored for the organization one more person founds. */
  const found = async ({ userId = "user_ana" }: { userId?: string } = {}) => {
    const { organization } = await service.createAndAssign({ userId, orgName: "ACME" });
    return { organizationId: organization.id, label: labelOf(organization.id) };
  };
  const warnings = () => lines.filter(({ level }) => level === WARN);
  return { service, found, labelOf, asked, lines, warnings };
}

const onePlacement = () => MemoryPlacementRepository.create({ placementIds: ["placement_free1"] });
const on = async () => true;
const off = async () => false;

describe("given a deployment with one placement", () => {
  describe("when a person founds an organization while the switch is on", () => {
    /** @scenario "A sign-up starts on the placement while the switch is on" */
    it("records the organization on the placement, by a switch read for the whole system", async () => {
      const { found, asked, warnings } = deployment({ placements: onePlacement(), readSwitch: on });

      expect((await found()).label).toBe("placement_free1");
      expect(asked).toEqual([
        { key: "release_new_organizations_on_placement", target: { kind: "system" } },
      ]);
      expect(warnings()).toEqual([]);
    });

    /** @scenario "The log says where each sign-up started" */
    it("logs the organization with its placement", async () => {
      const { found, lines } = deployment({ placements: onePlacement(), readSwitch: on });

      const { organizationId } = await found();

      expect(lines.findLine("info", "a sign-up's organization started")).toMatchObject({
        organizationId,
        placement: "placement_free1",
        reason: "switched_on",
      });
    });
  });

  describe("when a person founds an organization while the switch is off", () => {
    /** @scenario "A sign-up starts on the shared server while the switch is off" */
    it("records it on no placement and logs the shared server", async () => {
      const { found, lines } = deployment({ placements: onePlacement(), readSwitch: off });

      const { organizationId, label } = await found();

      expect(label).toBeNull();
      expect(lines.findLine("info", "a sign-up's organization started")).toMatchObject({
        organizationId,
        placement: "shared",
        reason: "switched_off",
      });
    });
  });

  describe("when the placement was never prepared and the switch is on", () => {
    /** @scenario "A sign-up starts on the shared server until the placement is prepared" */
    it("records each organization on no placement, and warns once with what to run", async () => {
      const { found, lines, warnings } = deployment({
        placements: onePlacement(),
        prepared: [],
        readSwitch: on,
      });

      expect((await found()).label).toBeNull();
      expect((await found({ userId: "user_ben" })).label).toBeNull();

      expect(warnings()).toEqual([
        expect.objectContaining({
          placementIds: ["placement_free1"],
          reason: "not_prepared",
          msg: expect.stringContaining("clickhouse-move-group with --prepare"),
        }),
      ]);
      expect(lines.findLine("info", "a sign-up's organization started")).toMatchObject({
        placement: "shared",
        reason: "not_prepared",
      });
    });
  });

  describe("when the switch cannot be read", () => {
    /** @scenario "A sign-up never fails because its placement cannot be chosen" */
    it("creates the organization on no placement and warns with the failure", async () => {
      const { found, warnings } = deployment({
        placements: onePlacement(),
        readSwitch: () => Promise.reject(new Error("the flag store is down")),
      });

      expect((await found()).label).toBeNull();
      expect(warnings()).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ message: "the flag store is down" }),
        }),
      ]);
    });
  });

  describe("when an organization is made in another way than a sign-up", () => {
    /** @scenario "Only a sign-up is given a placement" */
    it("records it on no placement and never reads the switch", async () => {
      const { service, labelOf, asked } = deployment({
        placements: onePlacement(),
        readSwitch: on,
      });

      const provisioned = await service.createForProvisioning({ name: "ACME" });
      await service.createSelfHostedCustomer({ organizationId: "org_customer", name: "ACME" });
      const system = await service.ensureSystemOrganization();

      const ids = [provisioned.organization.id, "org_customer", system.id];
      expect(ids.map((id) => labelOf(id) ?? null)).toEqual([null, null, null]);
      expect(asked).toEqual([]);
    });
  });
});

describe("given a deployment without a placement", () => {
  describe("when a person founds an organization", () => {
    /** @scenario "A deployment without a placement never asks for the switch" */
    it("records it on no placement and never reads the switch", async () => {
      const { found, asked, warnings } = deployment({ readSwitch: on });

      expect((await found()).label).toBeNull();
      expect(asked).toEqual([]);
      expect(warnings()).toEqual([]);
    });
  });
});

describe("given a deployment with two placements and the switch on", () => {
  describe("when two people each found an organization", () => {
    /** @scenario "With two placements a sign-up starts on the shared server" */
    it("records both on no placement and warns once with the placements' names", async () => {
      const placementIds = ["placement_free1", "placement_free2"];
      const { found, warnings } = deployment({
        placements: MemoryPlacementRepository.create({ placementIds }),
        readSwitch: on,
      });

      expect((await found()).label).toBeNull();
      expect((await found({ userId: "user_ben" })).label).toBeNull();
      expect(warnings()).toEqual([expect.objectContaining({ placementIds })]);
    });
  });
});

describe("given the list of placements cannot be read", () => {
  describe("when a person founds an organization", () => {
    /** @scenario "A sign-up never fails because its placement cannot be chosen" */
    it("creates it on no placement", async () => {
      const { found, warnings } = deployment({
        placements: new UnreadablePlacements(),
        readSwitch: on,
      });

      expect((await found()).label).toBeNull();
      expect(warnings()).toHaveLength(1);
    });
  });
});
