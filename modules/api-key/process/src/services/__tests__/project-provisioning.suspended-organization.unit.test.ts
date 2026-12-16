/**
 * A project provisioned through the projects API asks the organisation's standing before it writes
 * the project, so a refused key leaves no project behind (ADR-210).
 * Spec: modules/api-key/specs/credential-lineage.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { type AuthzApi, OrganizationSuspendedError } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyLineageService } from "../api-key-lineage.service.ts";
import { ProjectProvisioningService } from "../project-provisioning.service.ts";

const ORG_ID = "org_suspended";

function harness() {
  const written: string[] = [];
  const lineages = ApiKeyLineageService.create({
    repository: MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() }),
    authz: createApiFixture<AuthzApi>({
      getStanding: async () => ({ person: true, organization: false }),
    }),
    now: nowInstant,
  });
  const provisioning = ProjectProvisioningService.create({
    apiKeys: createApiFixture<ApiKeyApi>({
      create: async () => {
        throw new OrganizationSuspendedError();
      },
    }),
    organizations: createApiFixture<OrganizationApi>({}),
    projects: createApiFixture<ProjectApi>({
      createInOrganization: async (input) => {
        written.push(input.name);
        return { id: "project_1", name: input.name } as Project;
      },
    }),
    lineages,
  });
  return { provisioning, written };
}

describe("ProjectProvisioningService.provisionProject", () => {
  describe("when the organisation is not in standing", () => {
    /** @scenario A project provisioned in a suspended organisation is not written */
    it("refuses with organization_suspended and writes no project", async () => {
      const { provisioning, written } = harness();

      const refusal = await provisioning
        .provisionProject({
          organizationId: ORG_ID,
          userId: null,
          callerApiKeyId: "key_old_service",
          name: "Orphan",
          language: "python",
          framework: "openai",
        })
        .then(
          () => null,
          (error: unknown) => (HandledError.isHandled(error) ? error.code : error),
        );

      expect(refusal).toBe("organization_suspended");
      expect(written).toEqual([]);
    });
  });
});
