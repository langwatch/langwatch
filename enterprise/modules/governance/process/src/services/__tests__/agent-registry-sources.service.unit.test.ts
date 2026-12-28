// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** @see enterprise/modules/governance/specs/agent-registry.feature */
import type { AgentApi } from "@langwatch/agent-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { AgentRegistrySourcesService } from "../../features/registry/services/agent-registry-sources.service.ts";
import { MemoryAgentRegistrySettingsRepository } from "../../repositories/memory/memory.agent-registry-settings.repository.ts";
import { MemoryGovernanceRepositories } from "../../repositories/memory/memory.governance.repositories.ts";

const NOW = Temporal.Instant.from("2026-11-16T09:00:00Z");
const PROJECTS = Array.from({ length: 234 }, (_, index) => `project-${index}`);

describe("AgentRegistrySourcesService", () => {
  describe("given an organization with 234 projects whose spans each name an agent", () => {
    /** @scenario "The registry reads the traffic of many projects a few at a time" */
    it("reads four projects at once at most, and finds the agent of each", async () => {
      let running = 0;
      let peak = 0;
      const sources = AgentRegistrySourcesService.create({
        discoveredAgents: MemoryGovernanceRepositories.create().discoveredAgents,
        agents: createApiFixture<AgentApi>({
          list: async () => ({
            data: [],
            pagination: { page: 1, limit: 200, total: 0, totalPages: 1 },
          }),
        }),
        projects: createApiFixture<ProjectApi>({
          findLiveNonGovernanceIdsByOrganization: async () => PROJECTS,
          listNamesByIds: async () => [],
        }),
        organizations: createApiFixture<OrganizationApi>({
          findMembersWithDepartments: async () => [],
        }),
        traces: createApiFixture<TraceApi>({
          findAgentsSeen: async ({ projectId }) => {
            running += 1;
            peak = Math.max(peak, running);
            await new Promise((resolve) => setImmediate(resolve));
            running -= 1;
            return [
              {
                agentName: `agent of ${projectId}`,
                agentId: null,
                model: null,
                spanCount: 1,
                firstSeenMs: NOW.epochMilliseconds - 1_000,
                lastSeenMs: NOW.epochMilliseconds - 1_000,
              },
            ];
          },
        }),
        settings: MemoryAgentRegistrySettingsRepository.create(),
        publicBaseUrl: "https://app.langwatch.test",
        now: () => NOW,
      });

      const { drafts } = await sources.read({ organizationId: "org-1" });

      expect(peak).toBe(4);
      expect(drafts).toHaveLength(PROJECTS.length);
    });
  });
});
