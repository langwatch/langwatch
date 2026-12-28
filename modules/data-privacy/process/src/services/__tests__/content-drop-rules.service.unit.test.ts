/**
 * Spec: modules/data-privacy/specs/content-drop-rules.feature
 */
import type { DataPrivacyConfig, DataPrivacyScope } from "@langwatch/data-privacy-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyPolicyRepository } from "../../repositories/memory/memory.data-privacy.repository.ts";
import { ContentDropRulesService } from "../content-drop-rules.service.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";

const MADE_UP_PATTERN = "acme.secret_field.*";
const ACME = "org-acme";

let policies: MemoryDataPrivacyPolicyRepository;
let service: ContentDropRulesService;

const rule = (organizationId: string, scope: DataPrivacyScope, config: DataPrivacyConfig) =>
  policies.upsertForScope({ organizationId, scope, personalOnly: false, config });

const organizationScope = (scopeId: string): DataPrivacyScope => ({
  scopeType: "ORGANIZATION",
  scopeId,
});
const projectScope: DataPrivacyScope = { scopeType: "PROJECT", scopeId: "project-1" };

beforeEach(() => {
  policies = MemoryDataPrivacyPolicyRepository.create();
  service = ContentDropRulesService.create({
    policies,
    scopes: DataPrivacyProjectScopeService.create({
      repository: MemoryDataPrivacyProjectScopeRepository.create({
        projects: [
          {
            projectId: "project-1",
            organizationId: ACME,
            teamId: "team-1",
            isPersonal: false,
            departmentId: null,
          },
          {
            projectId: "project-elsewhere",
            organizationId: "org-other",
            teamId: "team-2",
            isPersonal: false,
            departmentId: null,
          },
        ],
      }),
    }),
  });
});

describe("ContentDropRulesService", () => {
  /** @scenario Only organizations with a rule that drops content are named */
  it("names only the organizations whose rules drop content", async () => {
    await rule(ACME, organizationScope(ACME), { categories: { input: { disposition: "drop" } } });
    await rule("org-other", organizationScope("org-other"), {
      categories: { input: { disposition: "restrict", audience: { admins: true } } },
    });

    await expect(
      service.findOrganizationsDroppingContent({
        organizationIds: ["org-other", ACME, "org-without-a-rule"],
      }),
    ).resolves.toEqual([ACME]);
  });

  /** @scenario A project answers what its nearest scopes drop and the rules behind it */
  it("answers categories, counts and dates, and never a pattern", async () => {
    const organizationRule = await rule(ACME, organizationScope(ACME), {
      categories: { input: { disposition: "drop" }, output: { disposition: "drop" } },
      customAttributes: [{ pattern: MADE_UP_PATTERN, disposition: "drop" }],
    });
    await rule(ACME, projectScope, { categories: { output: { disposition: "capture" } } });

    const drops = await service.findProjectContentDrops({
      organizationId: ACME,
      projectIds: ["project-1"],
    });

    expect(drops).toEqual([
      {
        projectId: "project-1",
        categories: ["input"],
        customDropPatterns: 1,
        rules: [
          {
            scopeType: "ORGANIZATION",
            personalOnly: false,
            categories: ["input", "output"],
            customDropPatterns: 1,
            createdAt: organizationRule.createdAt.getTime(),
            updatedAt: organizationRule.updatedAt.getTime(),
          },
        ],
      },
    ]);
    expect(JSON.stringify(drops)).not.toContain(MADE_UP_PATTERN);
  });

  /** @scenario A project that drops nothing is left out */
  it("leaves out a project whose own rule keeps what the organization drops", async () => {
    await rule(ACME, organizationScope(ACME), { categories: { input: { disposition: "drop" } } });
    await rule(ACME, projectScope, { categories: { input: { disposition: "capture" } } });

    await expect(
      service.findProjectContentDrops({ organizationId: ACME, projectIds: ["project-1"] }),
    ).resolves.toEqual([]);
  });

  /** @scenario A project of another organization is left out */
  it("leaves out a project placed in another organization", async () => {
    await rule(ACME, organizationScope(ACME), { categories: { input: { disposition: "drop" } } });

    await expect(
      service.findProjectContentDrops({ organizationId: ACME, projectIds: ["project-elsewhere"] }),
    ).resolves.toEqual([]);
  });
});
