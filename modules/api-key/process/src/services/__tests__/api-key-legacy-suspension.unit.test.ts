/**
 * @vitest-environment node
 * Suspending a person (ADR-209) retires the legacy project keys of the organizations only they
 * belong to, and forgets each one's held answer so the old key is refused at once.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { ApiKeyRepository } from "../../repositories/api-key.repository.ts";
import { MemoryApiKeyAnswerCacheRepository } from "../../repositories/memory/memory.api-key-answer-cache.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyLegacySuspensionService } from "../api-key-legacy-suspension.service.ts";
import { ApiKeyTokenResolutionService } from "../api-key-token-resolution.service.ts";
import { ApiKeyTokenService } from "../api-key-token.service.ts";
import type { ApiKeyDependencies, ApiKeyGrantId } from "../api-key.service.ts";

const OPERATOR = "user_operator";
const P1_KEY = "sk-lw-legacy-p1";

const identity = (projectId: string): ProjectIdentity => ({
  id: projectId,
  name: "Project",
  slug: projectId,
  teamId: "team_own",
  organizationId: "org_own",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
});

function harness() {
  const columns = new Map<string, string>([
    ["P1", P1_KEY],
    ["P2", "lw-revoked-earlier"],
  ]);
  const projects = createApiFixture<ProjectApi>({
    findIdByLegacyApiKey: async ({ token }) =>
      [...columns].find(([, apiKey]) => apiKey === token)?.[0] ?? null,
    findIdentity: async (projectId: string) => identity(projectId),
    markLegacyApiKeyUsed: async () => undefined,
    revokeLegacyApiKeysForSuspension: async ({ projectIds }) => {
      const retired: { projectId: string; token: string }[] = [];
      for (const projectId of projectIds) {
        const token = columns.get(projectId);
        if (!token || token.startsWith("lw-revoked-")) continue;
        columns.set(projectId, `lw-revoked-${projectId}`);
        retired.push({ projectId, token });
      }
      return { retired };
    },
  });
  const authz = createApiFixture<AuthzApi>();
  const dependencies: ApiKeyDependencies & { repository: ApiKeyRepository } = {
    authz,
    grants: authz,
    organizations: createApiFixture<OrganizationApi>(),
    projects,
    bindingIds: createApiFixture<ApiKeyGrantId>(),
    legacyGrants: { mint: () => void 0 },
    tokens: ApiKeyTokenService.create("test-pepper"),
    repository: MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() }),
  };
  const answers = MemoryApiKeyAnswerCacheRepository.create();
  const resolver = ApiKeyTokenResolutionService.create({ ...dependencies, answers });
  const lifecycle = ApiKeyLegacySuspensionService.create({
    projects,
    answers,
    resolution: resolver,
  });

  return { lifecycle, resolver, columns };
}

describe("ApiKeyLegacySuspensionService.revokeLegacyProjectKeys", () => {
  describe("given P1 with a live legacy key whose answer is held, and P2 revoked earlier", () => {
    describe("when the suspension retires the legacy keys of P1 and P2", () => {
      /** @scenario "A suspension retires the legacy project keys of the person's own organizations" */
      it("rotates P1 only, answers 1 and refuses P1's old key at once", async () => {
        const { lifecycle, resolver, columns } = harness();
        const before = await resolver.findResolvedToken({ token: P1_KEY });
        expect(before).toMatchObject({ type: "legacyProjectKey", project: { id: "P1" } });

        const answer = await lifecycle.revokeLegacyProjectKeys({
          projectIds: ["P1", "P2"],
          actorUserId: OPERATOR,
        });

        expect(answer).toEqual({ revoked: 1 });
        expect(columns.get("P1")).toBe("lw-revoked-P1");
        expect(columns.get("P2")).toBe("lw-revoked-earlier");
        await expect(resolver.findResolvedToken({ token: P1_KEY })).resolves.toBeNull();
      });
    });
  });

  describe("given the suspension already retired the legacy keys", () => {
    /** @scenario "Retiring legacy project keys twice changes nothing more" */
    it("answers 0", async () => {
      const { lifecycle } = harness();
      const input = { projectIds: ["P1", "P2"], actorUserId: OPERATOR };
      await lifecycle.revokeLegacyProjectKeys(input);

      await expect(lifecycle.revokeLegacyProjectKeys(input)).resolves.toEqual({ revoked: 0 });
    });
  });
});
