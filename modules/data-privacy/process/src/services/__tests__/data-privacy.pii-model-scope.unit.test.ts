/**
 * A staff session reads and sets which texts reach the PII redaction model on one rule (ADR-202).
 * @see modules/data-privacy/specs/pii-model-field-scope.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyConfig, DataPrivacyScope } from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createDataPrivacyTestScopes,
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyPolicyRepository } from "../../repositories/memory/memory.data-privacy.repository.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { DataPrivacyService } from "../data-privacy.service.ts";

const { organizationId, projectId, teamId } = dataPrivacyTestGraph;
const ORGANIZATION: DataPrivacyScope = { scopeType: "ORGANIZATION", scopeId: organizationId };
const PROJECT: DataPrivacyScope = { scopeType: "PROJECT", scopeId: projectId };
const TEAM: DataPrivacyScope = { scopeType: "TEAM", scopeId: teamId };

type StoredRule = { scope: DataPrivacyScope; config: DataPrivacyConfig; personalOnly?: boolean };

async function withRules(rules: readonly StoredRule[], { personal = false } = {}) {
  const repository = MemoryDataPrivacyPolicyRepository.create();
  const service = DataPrivacyService.create({
    repository,
    scopes: DataPrivacyProjectScopeService.create({
      repository: personal
        ? MemoryDataPrivacyProjectScopeRepository.create({
            projects: [dataPrivacyTestPlacement({ isPersonal: true })],
          })
        : createDataPrivacyTestScopes(),
    }),
    lineage: createApiFixture<AuthzApi>({
      checkScopeLineage: async () => ({ kind: "consistent" }),
    }),
    departments: MemoryDataPrivacyDirectoryRepository.create({ scopeOrganizationId: null }),
    apiKeys: createApiFixture<ApiKeyApi>({}),
  });
  for (const { scope, config, personalOnly = false } of rules) {
    await service.setForScope({
      organizationId,
      scope,
      personalOnly,
      config,
      mayNameNewKeys: false,
    });
  }
  const stored = () => repository.findAllInOrganization({ organizationId });
  /** Stores a rule without the service, so its policy cache is not cleared. */
  const storeQuietly = (scope: DataPrivacyScope, config: DataPrivacyConfig) =>
    repository.upsertForScope({ organizationId, scope, personalOnly: false, config });
  const configAt = async (scope: DataPrivacyScope, personalOnly = false) =>
    (await stored()).find(
      (rule) =>
        rule.scopeType === scope.scopeType &&
        rule.scopeId === scope.scopeId &&
        rule.personalOnly === personalOnly,
    )?.config;
  return { service, stored, configAt, storeQuietly };
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );

describe("DataPrivacyService model scope for staff", () => {
  describe("given an organization rule at the Strict level", () => {
    /** @scenario "Staff set the model scope on the rule that sets Strict" */
    it("writes each field once on that rule, keeps the rest, and answers the project's scope", async () => {
      const { service, configAt } = await withRules([
        { scope: ORGANIZATION, config: { pii: { level: "strict", exceptPatterns: ["ORD-1"] } } },
      ]);

      const answer = await service.setPiiModelScope({
        organizationId,
        projectId,
        scopeType: "ORGANIZATION",
        personalOnly: false,
        fields: ["user_name", " user_name ", "counterparty"],
        skipCategories: ["system", "system"],
      });

      expect(await configAt(ORGANIZATION)).toEqual({
        pii: {
          level: "strict",
          exceptPatterns: ["ORD-1"],
          fields: ["user_name", "counterparty"],
          skipCategories: ["system"],
        },
      });
      expect(answer).toEqual({
        projectId,
        level: "strict",
        fields: ["user_name", "counterparty"],
        skipCategories: ["system"],
        setAt: "ORGANIZATION",
        personalOnly: false,
      });
    });

    /** @scenario "Staff cannot set more than 50 distinct field names" */
    it("refuses 51 distinct names and takes 50 distinct names with repeats", async () => {
      const { service, configAt } = await withRules([
        { scope: ORGANIZATION, config: { pii: { level: "strict" } } },
      ]);
      const names = Array.from({ length: 51 }, (_, index) => `field_${index}`);

      await expect(
        codeOf(
          service.setPiiModelScope({
            organizationId,
            projectId,
            scopeType: "ORGANIZATION",
            personalOnly: false,
            fields: names,
            skipCategories: [],
          }),
        ),
      ).resolves.toBe("data_privacy_config_invalid");
      expect(await configAt(ORGANIZATION)).toEqual({ pii: { level: "strict" } });

      const fifty = names.slice(0, 50);
      await service.setPiiModelScope({
        organizationId,
        projectId,
        scopeType: "ORGANIZATION",
        personalOnly: false,
        fields: [...fifty, ...fifty],
        skipCategories: [],
      });
      expect((await configAt(ORGANIZATION))?.pii?.fields).toEqual(fifty);
    });
  });

  describe("given a policy cached at the Essential level", () => {
    /** @scenario "The staff read takes the level and its tier from the same stored rules" */
    it("answers the Strict project rule stored since, at the project tier", async () => {
      const { service, storeQuietly } = await withRules([
        { scope: ORGANIZATION, config: { pii: { level: "essential" } } },
      ]);
      await expect(service.getResolvedForProject({ projectId })).resolves.toMatchObject({
        pii: { level: "essential" },
      });
      await storeQuietly(PROJECT, { pii: { level: "strict", fields: ["user_name"] } });

      await expect(service.getPiiModelScope({ organizationId, projectId })).resolves.toEqual({
        projectId,
        level: "strict",
        fields: ["user_name"],
        skipCategories: [],
        setAt: "PROJECT",
        personalOnly: false,
      });
    });
  });

  describe("given a Strict team rule", () => {
    /** @scenario "Staff set the model scope on the project's team rule" */
    it("writes the team rule, keeps its other keys, and answers setAt TEAM", async () => {
      const { service, configAt } = await withRules([
        { scope: ORGANIZATION, config: { pii: { level: "essential" } } },
        {
          scope: TEAM,
          config: {
            categories: { output: { disposition: "drop" } },
            pii: { level: "custom", entities: ["PERSON"] },
          },
        },
      ]);

      const answer = await service.setPiiModelScope({
        organizationId,
        projectId,
        scopeType: "TEAM",
        personalOnly: false,
        fields: ["user_name"],
        skipCategories: ["tools"],
      });

      expect(await configAt(TEAM)).toEqual({
        categories: { output: { disposition: "drop" } },
        pii: {
          level: "custom",
          entities: ["PERSON"],
          fields: ["user_name"],
          skipCategories: ["tools"],
        },
      });
      expect(await configAt(ORGANIZATION)).toEqual({ pii: { level: "essential" } });
      expect(answer).toEqual({
        projectId,
        level: "custom",
        fields: ["user_name"],
        skipCategories: ["tools"],
        setAt: "TEAM",
        personalOnly: false,
      });
    });
  });

  describe("given a personal project held at Strict by a personal-only organization rule", () => {
    const rules: StoredRule[] = [
      { scope: ORGANIZATION, config: { pii: { level: "essential" } } },
      { scope: ORGANIZATION, personalOnly: true, config: { pii: { level: "strict" } } },
    ];

    /** @scenario "Staff set the model scope on the personal-only rule the read names" */
    it("reads the personal-only rule and writes exactly that rule", async () => {
      const { service, configAt } = await withRules(rules, { personal: true });

      await expect(service.getPiiModelScope({ organizationId, projectId })).resolves.toMatchObject({
        level: "strict",
        setAt: "ORGANIZATION",
        personalOnly: true,
      });
      const answer = await service.setPiiModelScope({
        organizationId,
        projectId,
        scopeType: "ORGANIZATION",
        personalOnly: true,
        fields: ["user_name"],
        skipCategories: [],
      });

      expect(await configAt(ORGANIZATION, true)).toEqual({
        pii: { level: "strict", fields: ["user_name"] },
      });
      expect(await configAt(ORGANIZATION)).toEqual({ pii: { level: "essential" } });
      expect(answer).toMatchObject({ fields: ["user_name"], personalOnly: true });
    });

    /** @scenario "Staff cannot write a rule the project's policy does not read" */
    it("refuses the shared rule for the personal project and the personal-only rule for a shared one", async () => {
      const personal = await withRules(rules, { personal: true });
      const shared = await withRules(rules);
      const write = { organizationId, projectId, scopeType: "ORGANIZATION" as const };

      await expect(
        codeOf(
          personal.service.setPiiModelScope({
            ...write,
            personalOnly: false,
            fields: ["user_name"],
            skipCategories: [],
          }),
        ),
      ).resolves.toBe("data_privacy_pii_model_scope_needs_strict");
      await expect(
        codeOf(
          shared.service.setPiiModelScope({
            ...write,
            personalOnly: true,
            fields: ["user_name"],
            skipCategories: [],
          }),
        ),
      ).resolves.toBe("data_privacy_pii_model_scope_needs_strict");
      expect(await personal.configAt(ORGANIZATION, true)).toEqual({ pii: { level: "strict" } });
      expect(await shared.configAt(ORGANIZATION, true)).toEqual({ pii: { level: "strict" } });
    });
  });

  describe("given a project rule at the Strict level with a model scope", () => {
    /** @scenario "Staff clear the model scope with empty lists" */
    it("drops the fields and the skipped categories", async () => {
      const { service, configAt } = await withRules([
        {
          scope: PROJECT,
          config: { pii: { level: "strict", fields: ["user_name"], skipCategories: ["tools"] } },
        },
      ]);

      const answer = await service.setPiiModelScope({
        organizationId,
        projectId,
        scopeType: "PROJECT",
        personalOnly: false,
        fields: [],
        skipCategories: [],
      });

      expect(await configAt(PROJECT)).toEqual({ pii: { level: "strict" } });
      expect(answer).toMatchObject({ fields: [], skipCategories: [], setAt: "PROJECT" });
    });
  });

  describe("given a project rule at the Essential level and no team rule", () => {
    /** @scenario "Staff cannot set a model scope on a rule below Strict, or on no rule" */
    it("refuses both targets and writes or creates no rule", async () => {
      const { service, stored } = await withRules([
        { scope: PROJECT, config: { pii: { level: "essential" } } },
      ]);
      const before = await stored();

      for (const scopeType of ["PROJECT", "TEAM"] as const) {
        await expect(
          codeOf(
            service.setPiiModelScope({
              organizationId,
              projectId,
              scopeType,
              personalOnly: false,
              fields: ["user_name"],
              skipCategories: [],
            }),
          ),
        ).resolves.toBe("data_privacy_pii_model_scope_needs_strict");
      }
      expect(await stored()).toEqual(before);
      expect((await stored()).some((rule) => rule.scopeId === teamId)).toBe(false);
    });
  });

  describe("given a session of another organization", () => {
    /** @scenario "Staff cannot read or set the model scope of another organization's project" */
    it("answers project_not_found for the read and the write and writes nothing", async () => {
      const { service, stored } = await withRules([
        { scope: ORGANIZATION, config: { pii: { level: "strict" } } },
      ]);
      const before = await stored();
      const other = { organizationId: "organization-2", projectId };

      await expect(codeOf(service.getPiiModelScope(other))).resolves.toBe("project_not_found");
      await expect(
        codeOf(
          service.setPiiModelScope({
            ...other,
            scopeType: "ORGANIZATION",
            personalOnly: false,
            fields: ["user_name"],
            skipCategories: [],
          }),
        ),
      ).resolves.toBe("project_not_found");
      expect(await stored()).toEqual(before);
    });
  });
});
