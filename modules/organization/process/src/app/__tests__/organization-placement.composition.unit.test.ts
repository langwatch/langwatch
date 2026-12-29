/**
 * The sign-up door of the composed module asks the deployment's placements and the operator's
 * switch, and the row it stores carries the answer.
 * @see modules/organization/specs/organization-placement.feature
 */
import type { IdentityApi, SsoTestArrivalApi } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryReleaseFlagsChannel } from "../../channels/memory/memory.release-flags.channel.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemoryPlacementPreparationRepository } from "../../repositories/memory/memory.placement-preparation.repository.ts";
import { MemoryPlacementRepository } from "../../repositories/memory/memory.placement.repository.ts";
import type { OrganizationLifecycleSenders } from "../../services/organization-lifecycle-notice.service.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const FOUNDER = { id: "user_ana", name: "Ana", email: "ana@acme.test" };

async function application() {
  const memory = MemoryOrganizationDatabase.create();
  const base = organizationModuleSetup({
    memory,
    permissions: TestAuthzApi.create({ people: [FOUNDER] }),
    identity: createApiFixture<IdentityApi>(
      {
        ssoTestArrival: () =>
          createApiFixture<SsoTestArrivalApi>({ standingFor: async () => ({ testing: false }) }),
      },
      "IdentityApi",
    ),
  });
  const flags = MemoryReleaseFlagsChannel.create();
  flags.release({ flag: "release_new_organizations_on_placement" });
  const app = await OrganizationModule.create({
    ...base,
    channels: { ...base.channels, flags },
    repositories: {
      ...base.repositories,
      placements: MemoryPlacementRepository.create({
        placementIds: ["placement_free1"],
      }),
      placementPreparations: MemoryPlacementPreparationRepository.create({
        placementIds: ["placement_free1"],
      }),
    },
  });
  app.connectLifecycle(
    createApiFixture<OrganizationLifecycleSenders>(
      { recordCreated: { send: async () => undefined } },
      "OrganizationLifecycleSenders",
    ),
  );
  return { app, memory };
}

describe("given an installed organization module with one placement and the switch on", () => {
  describe("when a person signs up and founds an organization", () => {
    /** @scenario "A sign-up starts on the placement while the switch is on" */
    it("stores the placement on the organization's row", async () => {
      const { app, memory } = await application();

      const { organization } = await app.createAndAssign({ orgName: "ACME" }, FOUNDER);

      expect(memory.organizations.get(organization.id)?.privateClickHouseLabel).toBe(
        "placement_free1",
      );
    });
  });
});
