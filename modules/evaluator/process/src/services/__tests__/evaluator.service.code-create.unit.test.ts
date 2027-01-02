import type { AuthzApi } from "@langwatch/authz-contract";
import type { Evaluator } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import type {
  EvaluatorRepository,
  PersistEvaluatorInput,
} from "../../repositories/evaluator.repository.ts";
import type { EvaluatorCodeExecution } from "../evaluator-code-execution.service.ts";
import { EvaluatorHistoryService } from "../evaluator-history.service.ts";
import { EvaluatorVersionService } from "../evaluator-version.service.ts";
import { EvaluatorService } from "../evaluator.service.ts";

/** The wire form of a config: what the repository row holds once persisted. */
function persistedConfig(config: PersistEvaluatorInput["config"]): Evaluator["config"] {
  return JSON.parse(JSON.stringify(config ?? null));
}

function notUsedHere(): Promise<never> {
  return Promise.reject(new Error("this repository member is not used in this case"));
}

function unusedRepository(): EvaluatorRepository {
  return {
    findById: notUsedHere,
    findByIdAcrossProjects: notUsedHere,
    findBySlug: notUsedHere,
    findByWorkflow: notUsedHere,
    findByIdOrSlug: notUsedHere,
    findAll: notUsedHere,
    countActiveByProjects: notUsedHere,
    countByModel: notUsedHere,
    findModelUses: notUsedHere,
    findPromptConditions: notUsedHere,
    findPinnedWorkflowVersionIds: notUsedHere,
    findCopies: notUsedHere,
    create: notUsedHere,
    update: notUsedHere,
    archive: notUsedHere,
    updateNameAndConfig: notUsedHere,
    findVersions: notUsedHere,
    findIdsHoldingTypes: notUsedHere,
    findVersion: notUsedHere,
    latestVersionNumbers: notUsedHere,
    findLabels: notUsedHere,
    assignLabel: notUsedHere,
    removeLabel: notUsedHere,
    holdGuardrails: notUsedHere,
    findUnversioned: notUsedHere,
    backfillFirstVersion: notUsedHere,
    findWithWorkflowPins: notUsedHere,
    findVersionsRunning: notUsedHere,
    clearWorkflowPins: notUsedHere,
    appendEngineMove: notUsedHere,
  };
}

function buildService() {
  const created: PersistEvaluatorInput[] = [];
  const repository: EvaluatorRepository = {
    ...unusedRepository(),
    create: async (input: PersistEvaluatorInput) => {
      created.push(input);
      return {
        ...input,
        config: persistedConfig(input.config),
        slug: input.slug ?? null,
        workflowId: input.workflowId ?? null,
        copiedFromEvaluatorId: input.copiedFromEvaluatorId ?? null,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } satisfies Evaluator;
    },
    findById: async ({ id, projectId }: { id: string; projectId: string }) => {
      const match = created.find((c) => c.id === id && c.projectId === projectId);
      if (!match) throw new Error("not found");
      return {
        ...match,
        config: persistedConfig(match.config),
        slug: match.slug ?? null,
        workflowId: match.workflowId ?? null,
        copiedFromEvaluatorId: match.copiedFromEvaluatorId ?? null,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } satisfies Evaluator;
    },
    findAll: async ({ projectId }: { projectId: string }) =>
      created
        .filter((c) => c.projectId === projectId)
        .map(
          (match) =>
            ({
              ...match,
              config: persistedConfig(match.config),
              slug: match.slug ?? null,
              workflowId: match.workflowId ?? null,
              copiedFromEvaluatorId: match.copiedFromEvaluatorId ?? null,
              archivedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            }) satisfies Evaluator,
        ),
  };

  const workflows = {} as never;
  const codeExecution: EvaluatorCodeExecution = {
    execute: () => Promise.reject(new Error("no code evaluator runs in this case")),
  };

  return EvaluatorService.create({
    repository,
    versions: EvaluatorVersionService.create({
      repository,
      users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
      permissions: createApiFixture<AuthzApi>({}),
      auditLog: { listEntityHistory: async () => [] },
    }),
    workflows,
    history: EvaluatorHistoryService.create({
      auditLog: {
        record: async () => ({ id: "audit", occurredAt: 0 }),
        listEntityHistory: async () => [],
        findByTargetKind: async () => [],
        findForOrganization: async () => [],
        hasRecordedSince: async () => false,
      },
      users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
    }),
    codeExecution,
    guardrails: { assertKeepsRunning: async () => undefined },
    generateId: () => "generated-id",
  });
}

describe("EvaluatorService create with a code evaluator", () => {
  describe("given valid code, inputs and outputs", () => {
    /** @scenario Create a code evaluator from the drawer */
    it("creates a code evaluator with the code in its config and no workflow record", async () => {
      const service = buildService();

      const result = await service.create({
        id: "evaluator_code_1",
        projectId: "test-project-id",
        name: "My Code Evaluator",
        type: "code",
        config: {
          code: 'class Code:\n    def __call__(self, output: str):\n        return {"passed": True}\n',
          inputs: [{ identifier: "output", type: "str" }],
          outputs: [{ identifier: "passed", type: "bool" }],
        },
      });

      expect(result.type).toBe("code");
      expect(result.workflowId).toBeNull();
      expect((result.config as { code: string }).code).toContain("class Code");
    });
  });

  describe("given an invalid code evaluator config", () => {
    /** @scenario Create a code evaluator from the drawer */
    it("rejects the create with no code, inputs, or outputs", async () => {
      const service = buildService();

      await expect(
        service.create({
          id: "evaluator_code_broken",
          projectId: "test-project-id",
          name: "Broken Code Evaluator",
          type: "code",
          config: { inputs: [], outputs: [] },
        }),
      ).rejects.toThrow(ZodError);
    });
  });

  describe("given a saved code evaluator", () => {
    /** @scenario Code evaluator inputs drive the mapping UI */
    it("computes its fields and output fields from the config", async () => {
      const service = buildService();

      const created = await service.create({
        id: "evaluator_code_fields",
        projectId: "test-project-id",
        name: "Fields Code Evaluator",
        type: "code",
        config: {
          code: 'class Code:\n    def __call__(self, output: str, expected_output: str):\n        return {"passed": True, "score": 1.0}\n',
          inputs: [
            { identifier: "output", type: "str" },
            { identifier: "expected_output", type: "str" },
          ],
          outputs: [
            { identifier: "passed", type: "bool" },
            { identifier: "score", type: "float" },
          ],
        },
      });

      const withFields = await service.getAllWithFields({ projectId: "test-project-id" });
      const fetched = withFields.find((e) => e.id === created.id);

      expect(fetched?.fields.map((f) => f.identifier)).toEqual(["output", "expected_output"]);
      expect(fetched?.outputFields.map((f) => f.identifier)).toEqual(["passed", "score"]);
    });
  });
});
