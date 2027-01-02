import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import type { TraceEvaluationData } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import type { EvaluationRunRepository } from "../../../../repositories/evaluation.repository.ts";
import { withMappedInputs } from "../evaluation-draft-test-mapped.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";

const EARLIER: TraceEvaluationData = {
  evaluationId: "evaluation-1",
  evaluatorId: "evaluator-1",
  evaluatorType: "langevals/exact_match",
  evaluatorName: null,
  traceId: "trace-1",
  isGuardrail: false,
  status: "processed",
  score: 1,
  passed: true,
  label: null,
  details: null,
  error: "it broke",
  inputs: { input: "hello" },
  timestamps: { scheduledAt: 10, startedAt: 11, completedAt: null },
};

const READS_EVALUATIONS: MappingState = {
  mapping: { earlier: { source: "evaluations" } },
  expansions: [],
};

function buildService({ earlier }: { earlier: TraceEvaluationData[] }) {
  const trace: Trace = {
    trace_id: "trace-1",
    project_id: "proj-1",
    metadata: {},
    input: { value: "hello" },
    output: { value: "world" },
    timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    spans: [],
  };
  const findTraceEvaluations = vi.fn<EvaluationRunRepository["findTraceEvaluations"]>(
    async () => earlier,
  );
  const authorizeInternal = vi.fn(async ({ projectId }: { projectId: string }) =>
    ownProof({ projectId }),
  );
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    traces: createApiFixture<TraceApi>({
      readTracesWithSpans: async () => [trace],
      readThreadsTraces: async () => [],
    }),
    runs: { findTraceEvaluations },
    authz: { authorizeInternal },
    spanDigest: { format: async () => "", formatThread: async () => "" },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: { evaluate: async () => ({ status: "processed", passed: true }) },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: {
      run: () => {
        throw new Error("no workflow here");
      },
    },
    judges: {
      judge: () => {
        throw new Error("no judge here");
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>({
      evaluatePiiOnModel: async () => ({ kind: "answered", findings: [], anonymized: undefined }),
    }),
  });
  return { service, trace, findTraceEvaluations, authorizeInternal };
}

const params = {
  projectId: "proj-1",
  traceId: "trace-1",
  evaluatorType: "presidio/pii_detection",
  settings: null,
};

describe("a mapping that reads the trace's earlier evaluations", () => {
  /** @scenario "A mapping that reads earlier evaluations gets evaluation's own runs for the trace" */
  it("reads them from evaluation's own runs as the platform for that project, in the trace's shape", async () => {
    const { service, trace, findTraceEvaluations, authorizeInternal } = buildService({
      earlier: [EARLIER],
    });

    await service.executeForTrace({ ...params, mappings: READS_EVALUATIONS });

    expect(authorizeInternal).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj-1", permission: "traces:view" }),
    );
    expect(findTraceEvaluations).toHaveBeenCalledWith({
      authorization: expect.anything(),
      traceIds: ["trace-1"],
    });
    expect(trace.evaluations).toEqual([
      {
        evaluation_id: "evaluation-1",
        evaluator_id: "evaluator-1",
        name: "",
        type: "langevals/exact_match",
        is_guardrail: false,
        status: "processed",
        passed: true,
        score: 1,
        label: null,
        details: null,
        error: { has_error: true, message: "it broke", stacktrace: [] },
        inputs: { input: "hello" },
        timestamps: { inserted_at: 10, started_at: 11, finished_at: null },
      },
    ]);
  });

  /** @scenario "A mapping that reads earlier evaluations gets evaluation's own runs for the trace" */
  it("attaches none when the trace has no earlier evaluations", async () => {
    const { service, trace } = buildService({ earlier: [] });

    await service.executeForTrace({ ...params, mappings: READS_EVALUATIONS });

    expect(trace.evaluations).toEqual([]);
  });

  /** @scenario "A mapping that reads no earlier evaluations does not read them" */
  it("reads nothing when no mapping reads the evaluations source", async () => {
    const { service, findTraceEvaluations, authorizeInternal } = buildService({
      earlier: [EARLIER],
    });

    await service.executeForTrace({ ...params, mappings: null });

    expect(findTraceEvaluations).not.toHaveBeenCalled();
    expect(authorizeInternal).not.toHaveBeenCalled();
  });
});

describe("the earlier evaluations a member's own run reads", () => {
  const WITH_DETAILS: TraceEvaluationData = {
    ...EARLIER,
    status: "error",
    label: "match",
    details: "said hello",
  };
  const VERDICT = { status: "error", score: 1, passed: true, label: "match" };
  const FULL = {
    ...VERDICT,
    details: "said hello",
    error: { message: "it broke" },
    inputs: { input: "hello" },
  };
  const BLANK = {
    ...VERDICT,
    details: null,
    error: { has_error: true, message: "" },
    inputs: null,
  };
  const viewerOf = ({
    input = true,
    output = true,
    tools = true,
  }: {
    input?: boolean;
    output?: boolean;
    tools?: boolean;
  }): Protections => ({
    canSeeCosts: true,
    canSeeCapturedInput: input,
    canSeeCapturedOutput: output,
    contentCategories: {
      input: { canSee: input, restrictVisibleTo: null },
      output: { canSee: output, restrictVisibleTo: null },
      system: { canSee: true, restrictVisibleTo: null },
      tools: { canSee: tools, restrictVisibleTo: "Admins" },
    },
  });

  async function previewedFor({ viewer }: { viewer: Protections }) {
    const { service } = buildService({ earlier: [WITH_DETAILS] });
    const [previewed] = await withMappedInputs({
      deps: {
        execution: service,
        traces: createApiFixture<TraceApi>({ resolveViewerProtections: async () => viewer }),
      },
      projectId: params.projectId,
      userId: "user-1",
      level: "trace",
      // A code evaluator takes the mapped data as built.
      mapped: { evaluatorType: "code/evaluator-1", mappings: READS_EVALUATIONS },
      hasVariables: false,
      traces: [{ traceId: params.traceId, variables: {} }],
    });
    // A mapped list reaches the evaluator as JSON text.
    return JSON.parse(String(previewed?.variables.earlier)) as unknown;
  }

  async function rescoredFor({ viewer }: { viewer: Protections }) {
    const { service, trace } = buildService({ earlier: [WITH_DETAILS] });
    await service.rescoreTrace({
      input: { ...params, settings: {}, mappings: READS_EVALUATIONS },
      protections: viewer,
    });
    return trace.evaluations;
  }

  describe.each([
    { door: "a preview of an unsaved evaluation", readFor: previewedFor },
    { door: "an evaluation run on a trace", readFor: rescoredFor },
  ])("given $door", ({ readFor }) => {
    /** @scenario "Earlier evaluations' details follow the viewer's access to the trace's content" */
    it.each([
      { hidden: "input and output", viewer: viewerOf({ input: false, output: false }) },
      { hidden: "output", viewer: viewerOf({ output: false }) },
      { hidden: "input", viewer: viewerOf({ input: false }) },
      { hidden: "only tool calls", viewer: viewerOf({ tools: false }) },
      {
        hidden: "an unstated set of categories",
        viewer: { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true },
      },
    ])("keeps the verdict and blanks the text when $hidden is hidden", async ({ viewer }) => {
      expect(await readFor({ viewer })).toMatchObject([BLANK]);
    });

    /** @scenario "Earlier evaluations' details follow the viewer's access to the trace's content" */
    it("gives them in full to a member who may read input, output and tool calls", async () => {
      expect(await readFor({ viewer: viewerOf({}) })).toMatchObject([FULL]);
    });
  });

  /** @scenario "Earlier evaluations' details follow the viewer's access to the trace's content" */
  it("gives them in full to a run no member asked for", async () => {
    const { service, trace } = buildService({ earlier: [WITH_DETAILS] });

    await service.executeForTrace({ ...params, mappings: READS_EVALUATIONS });

    expect(trace.evaluations).toMatchObject([FULL]);
  });
});
