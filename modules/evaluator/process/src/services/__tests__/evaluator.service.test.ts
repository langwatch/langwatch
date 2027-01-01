import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EvaluatorInvalidConfigError,
  EvaluatorNotFoundError,
  EvaluatorWorkflowAlreadyAssignedError,
  standardEvaluatorOutputFields,
  type Evaluator,
} from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import type { EvaluatorRepository } from "../../repositories/evaluator.repository.ts";
import type { EvaluatorCodeExecution } from "../evaluator-code-execution.service.ts";
import { EvaluatorHistoryService } from "../evaluator-history.service.ts";
import { EvaluatorVersionService } from "../evaluator-version.service.ts";
import { EvaluatorService } from "../evaluator.service.ts";

const baseEvaluator: Evaluator = {
  id: "e1",
  projectId: "p1",
  name: "Exact",
  slug: "exact",
  type: "evaluator",
  config: { evaluatorType: "langevals/exact_match" },
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function evaluator(overrides: Partial<Evaluator> = {}): Evaluator {
  return { ...baseEvaluator, ...overrides };
}

function repository(overrides: Partial<EvaluatorRepository> = {}): EvaluatorRepository {
  return {
    findById: vi.fn().mockResolvedValue(baseEvaluator),
    findByIdAcrossProjects: vi.fn().mockResolvedValue(baseEvaluator),
    findBySlug: vi.fn().mockResolvedValue(baseEvaluator),
    findByWorkflow: vi.fn().mockResolvedValue(baseEvaluator),
    findByIdOrSlug: vi.fn().mockResolvedValue(baseEvaluator),
    findAll: vi.fn().mockResolvedValue([baseEvaluator]),
    create: vi.fn().mockResolvedValue(baseEvaluator),
    update: vi.fn().mockResolvedValue(baseEvaluator),
    archive: vi.fn().mockResolvedValue(baseEvaluator),
    findCopies: vi.fn().mockResolvedValue([]),
    updateNameAndConfig: vi.fn().mockResolvedValue(undefined),
    latestVersionNumbers: vi.fn().mockResolvedValue(new Map()),
    findVersion: vi.fn().mockResolvedValue(undefined),
    findVersions: vi.fn().mockResolvedValue([]),
    findIdsHoldingTypes: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as EvaluatorRepository;
}

function workflows(overrides: Partial<WorkflowApi> = {}): WorkflowApi {
  return createApiFixture<WorkflowApi>({
    assertInProject: vi.fn().mockResolvedValue(undefined),
    getById: vi.fn().mockResolvedValue({ id: "w1", publishedId: null }),
    getFields: vi.fn().mockResolvedValue({
      workflowId: "w1",
      workflowName: "Workflow",
      fields: [],
      outputFields: [],
    }),
    ...overrides,
  });
}

function service(
  options: {
    repository?: EvaluatorRepository;
    workflows?: WorkflowApi;
    codeExecution?: EvaluatorCodeExecution;
  } = {},
): EvaluatorService {
  const evaluatorRepository = options.repository ?? repository();
  return EvaluatorService.create({
    repository: evaluatorRepository,
    versions: EvaluatorVersionService.create({
      repository: evaluatorRepository,
      users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
      permissions: createApiFixture<AuthzApi>({}),
      auditLog: { listEntityHistory: async () => [] },
    }),
    workflows: options.workflows ?? workflows(),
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
    codeExecution: options.codeExecution ?? {
      async execute() {
        return { status: "success", result: {} };
      },
    },
    guardrails: { assertKeepsRunning: async () => undefined },
    generateId: () => "test",
  });
}

describe("EvaluatorService", () => {
  it("converts a successful code execution into processed scalar results", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ status: "success", result: { passed: "true", score: "0.75" } });
    const evaluators = service({
      repository: repository({
        findById: vi.fn().mockResolvedValue(
          evaluator({
            type: "code",
            config: {
              code: "class Code: ...",
              inputs: [{ identifier: "output", type: "str" }],
              outputs: [{ identifier: "passed", type: "bool" }],
            },
          }),
        ),
      }),
      workflows: workflows({ enrichStudioEvent: vi.fn(({ event }) => event) }),
      codeExecution: { execute },
    });

    await expect(
      evaluators.executeCode({
        projectId: "p1",
        evaluatorId: "e1",
        data: { output: "hello" },
      }),
    ).resolves.toMatchObject({ status: "processed", passed: true, score: 0.75 });
  });

  it("surfaces code exceptions in the evaluator error envelope", async () => {
    const evaluators = service({
      repository: repository({
        findById: vi.fn().mockResolvedValue(
          evaluator({
            type: "code",
            config: {
              code: "raise ValueError()",
              inputs: [{ identifier: "output", type: "str" }],
              outputs: [{ identifier: "passed", type: "bool" }],
            },
          }),
        ),
      }),
      workflows: workflows({ enrichStudioEvent: vi.fn(({ event }) => event) }),
      codeExecution: {
        async execute() {
          return {
            status: "error",
            error: {
              type: "python_error",
              message: "intentional kaboom",
              traceback: "Traceback: ...",
            },
          };
        },
      },
    });

    await expect(
      evaluators.executeCode({
        projectId: "p1",
        evaluatorId: "e1",
        data: { output: "boom" },
      }),
    ).resolves.toMatchObject({
      status: "error",
      details: "intentional kaboom",
      traceback: ["Traceback: ..."],
    });
  });
  /** @scenario "Missing evaluators have explicit result semantics" */
  it("keeps nullable lookup and throwing lookup distinct", async () => {
    const missing = repository({
      findById: vi.fn().mockResolvedValue(void 0),
    });
    const evaluators = service({ repository: missing });

    await expect(evaluators.findById({ id: "missing", projectId: "p1" })).resolves.toEqual([]);
    await expect(evaluators.getById({ id: "missing", projectId: "p1" })).rejects.toBeInstanceOf(
      EvaluatorNotFoundError,
    );
  });

  it("resolves a saved evaluator for the legacy execution transport", async () => {
    const evaluators = service({
      repository: repository({
        findByIdOrSlug: vi.fn().mockResolvedValue(
          evaluator({
            config: {
              evaluatorType: "langevals/exact_match",
              settings: { case_sensitive: true },
            },
          }),
        ),
      }),
    });

    await expect(
      evaluators.resolveForExecution({ idOrSlug: "exact", projectId: "p1" }),
    ).resolves.toEqual({
      evaluatorId: "e1",
      name: "Exact",
      checkType: "langevals/exact_match",
      settings: { case_sensitive: true },
      version: null,
      verdictEngine: null,
    });
  });

  it("rejects an invalid code evaluator before dispatch", async () => {
    const evaluators = service({
      repository: repository({
        findByIdOrSlug: vi
          .fn()
          .mockResolvedValue(evaluator({ type: "code", config: { code: "" } })),
      }),
    });

    await expect(
      evaluators.resolveForExecution({ idOrSlug: "broken", projectId: "p1" }),
    ).rejects.toBeInstanceOf(EvaluatorInvalidConfigError);
  });

  it("derives workflow execution inputs from the workflow version the evaluator runs", async () => {
    const getFields = vi.fn().mockResolvedValue({
      workflowId: "w1",
      workflowName: "Workflow",
      fields: [{ identifier: "input", type: "str" }],
      outputFields: [],
    });
    const evaluators = service({
      repository: repository({
        findByIdOrSlug: vi
          .fn()
          .mockResolvedValue(
            evaluator({ type: "workflow", workflowId: "w1", workflowVersionId: "v1" }),
          ),
      }),
      workflows: workflows({ getFields }),
    });

    await expect(
      evaluators.resolveForExecution({ idOrSlug: "workflow", projectId: "p1" }),
    ).resolves.toMatchObject({
      checkType: "custom/w1",
      requiredFields: ["input"],
    });
    expect(getFields).toHaveBeenCalledWith({ workflowId: "w1", projectId: "p1", versionId: "v1" });
  });

  it("keeps one workflow owned by one evaluator", async () => {
    const evaluators = service({
      repository: repository({
        findByWorkflow: vi
          .fn()
          .mockResolvedValue(evaluator({ id: "existing", workflowId: "w1", type: "workflow" })),
      }),
    });

    await expect(
      evaluators.create({
        id: "e2",
        projectId: "p1",
        name: "Second",
        type: "workflow",
        config: {},
        workflowId: "w1",
      }),
    ).rejects.toBeInstanceOf(EvaluatorWorkflowAlreadyAssignedError);
  });

  it("refuses a workflow from another project on create", async () => {
    const create = vi.fn();
    const evaluators = service({
      repository: repository({ create }),
      workflows: workflows({
        assertInProject: vi.fn().mockRejectedValue(new Error("workflow is not in project")),
      }),
    });

    await expect(
      evaluators.create({
        id: "e2",
        projectId: "p1",
        name: "Foreign workflow",
        type: "workflow",
        config: {},
        workflowId: "w2",
      }),
    ).rejects.toThrow("workflow is not in project");
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a workflow from another project on update", async () => {
    const update = vi.fn();
    const evaluators = service({
      repository: repository({ update }),
      workflows: workflows({
        assertInProject: vi.fn().mockRejectedValue(new Error("workflow is not in project")),
      }),
    });

    await expect(
      evaluators.update({ id: "e1", projectId: "p1", data: { workflowId: "w2" } }),
    ).rejects.toThrow("workflow is not in project");
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses a workflow from another project when the update also moves to code", async () => {
    const update = vi.fn();
    const evaluators = service({
      repository: repository({ update }),
      workflows: workflows({
        assertInProject: vi.fn().mockRejectedValue(new Error("workflow is not in project")),
      }),
    });

    await expect(
      evaluators.update({ id: "e1", projectId: "p1", data: { type: "code", workflowId: "w2" } }),
    ).rejects.toThrow("workflow is not in project");
    expect(update).not.toHaveBeenCalled();
  });

  it("validates a code evaluator config even when its type is unchanged", async () => {
    const evaluators = service({
      repository: repository({
        findById: vi.fn().mockResolvedValue(evaluator({ type: "code" })),
      }),
    });

    await expect(
      evaluators.update({
        id: "e1",
        projectId: "p1",
        data: { config: { code: "", inputs: [], outputs: [] } },
      }),
    ).rejects.toThrow(ZodError);
  });

  it("never adds the legacy sticky details output", () => {
    expect(standardEvaluatorOutputFields).toEqual([
      { identifier: "passed", type: "bool" },
      { identifier: "score", type: "float" },
      { identifier: "label", type: "str" },
    ]);
    expect(standardEvaluatorOutputFields).not.toContainEqual(
      expect.objectContaining({ identifier: "details" }),
    );
  });

  it.each([
    {
      evaluatorType: "langevals/exact_match",
      fields: [
        { identifier: "output", type: "str" },
        { identifier: "expected_output", type: "str" },
      ],
      outputFields: [{ identifier: "passed", type: "bool" }],
    },
    {
      evaluatorType: "langevals/llm_boolean",
      fields: [
        { identifier: "input", type: "str", optional: true },
        { identifier: "output", type: "str", optional: true },
        { identifier: "contexts", type: "list", optional: true },
      ],
      outputFields: [{ identifier: "passed", type: "bool" }],
    },
    {
      evaluatorType: "langwatch/agent_judge",
      fields: [
        { identifier: "input", type: "str", optional: true },
        { identifier: "output", type: "str", optional: true },
        { identifier: "contexts", type: "list", optional: true },
      ],
      outputFields: [{ identifier: "passed", type: "bool" }],
    },
    {
      evaluatorType: "ragas/response_relevancy",
      fields: [
        { identifier: "input", type: "str" },
        { identifier: "output", type: "str" },
      ],
      outputFields: [{ identifier: "score", type: "float" }],
    },
    {
      evaluatorType: "presidio/pii_detection",
      fields: [
        { identifier: "input", type: "str", optional: true },
        { identifier: "output", type: "str", optional: true },
      ],
      outputFields: [
        { identifier: "score", type: "float" },
        { identifier: "passed", type: "bool" },
      ],
    },
  ])(
    "derives $evaluatorType fields from the canonical definition",
    async ({ evaluatorType, fields, outputFields }) => {
      const evaluators = service({
        repository: repository({
          findById: vi.fn().mockResolvedValue(evaluator({ config: { evaluatorType } })),
        }),
      });

      const [result] = await evaluators.findByIdWithFields({
        id: "e1",
        projectId: "p1",
      });

      expect(result?.fields).toEqual(fields);
      expect(result?.outputFields).toEqual(outputFields);
      expect(result?.outputFields).not.toContainEqual(
        expect.objectContaining({ identifier: "details" }),
      );
    },
  );

  it.each([
    { resultType: "score", answer: { identifier: "score", type: "float" } },
    { resultType: "category", answer: { identifier: "label", type: "str" } },
  ])("answers an agent judge's $resultType in $answer.identifier", async (one) => {
    const config = {
      evaluatorType: "langwatch/agent_judge",
      settings: {
        model: "openai/gpt-6-luna",
        prompt: "Judge {{output}}",
        resultType: one.resultType,
        categories: [{ name: "kept", description: "The promise was kept" }],
      },
    };
    const evaluators = service({
      repository: repository({ findById: vi.fn().mockResolvedValue(evaluator({ config })) }),
    });

    const [result] = await evaluators.findByIdWithFields({ id: "e1", projectId: "p1" });

    expect(result?.outputFields).toContainEqual(one.answer);
  });

  it("uses empty inputs and standard outputs for an unknown evaluator", async () => {
    const evaluators = service({
      repository: repository({
        findById: vi
          .fn()
          .mockResolvedValue(evaluator({ config: { evaluatorType: "unknown/evaluator" } })),
      }),
    });

    const [result] = await evaluators.findByIdWithFields({
      id: "e1",
      projectId: "p1",
    });

    expect(result?.fields).toEqual([]);
    expect(result?.outputFields).toEqual(standardEvaluatorOutputFields);
  });

  it("uses configured code inputs and outputs", async () => {
    const evaluators = service({
      repository: repository({
        findById: vi.fn().mockResolvedValue(
          evaluator({
            type: "code",
            config: {
              code: "def evaluate(): return True",
              inputs: [{ identifier: "input", type: "str" }],
              outputs: [{ identifier: "passed", type: "bool" }],
            },
          }),
        ),
      }),
    });

    const [result] = await evaluators.findByIdWithFields({
      id: "e1",
      projectId: "p1",
    });

    expect(result?.fields).toEqual([{ identifier: "input", type: "str" }]);
    expect(result?.outputFields).toEqual([{ identifier: "passed", type: "bool" }]);
  });

  it("gets workflow fields through the canonical workflow service", async () => {
    const getFields = vi.fn().mockResolvedValue({
      workflowId: "w1",
      workflowName: "Workflow",
      workflowIcon: "sparkles",
      fields: [{ identifier: "input", type: "str" }],
      outputFields: [{ identifier: "result", type: "float" }],
    });
    const evaluators = service({
      repository: repository({
        findById: vi.fn().mockResolvedValue(evaluator({ type: "workflow", workflowId: "w1" })),
      }),
      workflows: workflows({ getFields }),
    });

    const [result] = await evaluators.findByIdWithFields({
      id: "e1",
      projectId: "p1",
    });

    expect(getFields).toHaveBeenCalledWith({
      workflowId: "w1",
      projectId: "p1",
      versionId: null,
    });
    expect(result?.fields).toEqual([{ identifier: "input", type: "str" }]);
    expect(result?.outputFields).toEqual([{ identifier: "result", type: "float" }]);
    expect(result?.workflowName).toBe("Workflow");
    expect(result?.workflowIcon).toBe("sparkles");
  });

  it("falls back to standard outputs when a workflow declares none", async () => {
    const evaluators = service({
      repository: repository({
        findById: vi.fn().mockResolvedValue(evaluator({ type: "workflow", workflowId: "w1" })),
      }),
    });

    const [result] = await evaluators.findByIdWithFields({
      id: "e1",
      projectId: "p1",
    });

    expect(result?.fields).toEqual([]);
    expect(result?.outputFields).toEqual(standardEvaluatorOutputFields);
  });

  it("enriches every evaluator returned by the repository", async () => {
    const evaluators = service({
      repository: repository({
        findAll: vi.fn().mockResolvedValue([
          evaluator(),
          evaluator({
            id: "e2",
            config: { evaluatorType: "langevals/llm_boolean" },
          }),
        ]),
      }),
    });

    const result = await evaluators.getAllWithFields({ projectId: "p1" });

    expect(result).toHaveLength(2);
    expect(result.every((item) => item.fields.length > 0)).toBe(true);
  });
});
