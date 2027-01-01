/**
 * A member's own run never judges what the trace read put in place of hidden content.
 * @see modules/evaluation/specs/evaluation-hidden-content.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { HIDDEN_CONTENT_SKIP_DETAILS } from "../../../../rules/evaluation-read-protections.rules.ts";
import { withMappedInputs } from "../evaluation-draft-test-mapped.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const QUESTION = "How much is left?";
const TOOL_RESULT = "balance 9120";
const INSTRUCTIONS = "Be kind.";

const viewer = ({ tools = true, system = true }: { tools?: boolean; system?: boolean }) =>
  ({
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: { canSee: true, restrictVisibleTo: null },
      output: { canSee: true, restrictVisibleTo: null },
      system: { canSee: system, restrictVisibleTo: "Admins" },
      tools: { canSee: tools, restrictVisibleTo: "Admins" },
    },
  }) satisfies Protections;

const MAPS_INPUT: MappingState = { mapping: { input: { source: "input" } }, expansions: [] };
const MAPS_BOTH: MappingState = {
  mapping: { input: { source: "input" }, output: { source: "output" } },
  expansions: [],
};
const MAPS_SPANS: MappingState = { mapping: { steps: { source: "spans" } }, expansions: [] };
const MAPS_THREAD: MappingState = {
  mapping: { turns: { type: "thread", source: "traces", selectedFields: ["input", "output"] } },
  expansions: [],
};

/** A trace as the trace module answers it: tool text and system instructions by the reader. */
function traceFor({
  protections,
  id = "trace-1",
  output,
  stepOutput = output,
}: {
  protections: unknown;
  id?: string;
  output: Output;
  stepOutput?: Output;
}): Trace {
  const categories = (protections as Protections).contentCategories;
  const read = ({ text, isTool }: Output) =>
    isTool && categories?.tools.canSee === false ? PLACEHOLDER : text;
  return {
    trace_id: id,
    project_id: "proj-1",
    metadata: { thread_id: "thread-1" },
    input: { value: QUESTION },
    output: { value: read(output) },
    timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    spans: [
      {
        span_id: "step-1",
        trace_id: id,
        type: "llm",
        output: { type: "text", value: read(stepOutput) },
        params: {
          gen_ai: {
            system_instructions: categories?.system.canSee === false ? PLACEHOLDER : INSTRUCTIONS,
          },
        },
        timestamps: { started_at: 1, finished_at: 2 },
      },
    ],
  };
}

type Output = { text: string; isTool: boolean };
const FROM_TOOL: Output = { text: TOOL_RESULT, isTool: true };
const SAID: Output = { text: "You have enough.", isTool: false };

function buildService({
  output = FROM_TOOL,
  stepOutput = output,
  otherTurn = SAID,
}: { output?: Output; stepOutput?: Output; otherTurn?: Output } = {}) {
  const readTracesWithSpans = vi.fn<TraceApi["readTracesWithSpans"]>(async ({ protections }) => [
    traceFor({ protections, output, stepOutput }),
  ]);
  const evaluate = vi.fn(async () => ({
    kind: "answered" as const,
    findings: [],
    anonymized: undefined,
  }));
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    traces: createApiFixture<TraceApi>({
      readTracesWithSpans,
      readThreadsTraces: async ({ protections }) => [
        traceFor({ protections, output }),
        traceFor({ protections, id: "trace-2", output: otherTurn }),
      ],
    }),
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: async ({ projectId }) => ownProof({ projectId }) },
    spanDigest: { format: async () => "", formatThread: async () => "" },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: {
      evaluate: async () => {
        throw new Error("no such call in these cases");
      },
    },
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
    privacy: createApiFixture<DataPrivacyApi>({ evaluatePiiOnModel: evaluate }),
    media: judgeFiles(),
  });
  return { service, evaluate, readTracesWithSpans };
}

const run = { projectId: "proj-1", traceId: "trace-1", evaluatorType: "presidio/pii_detection" };
/** A code evaluator takes the mapped data as built. */
const codeRun = { ...run, evaluatorType: "code/evaluator-1", settings: null };
const SKIPPED = { kind: "skipped", details: HIDDEN_CONTENT_SKIP_DETAILS };

describe("given a member who may not see tool calls", () => {
  const protections = viewer({ tools: false });

  describe("when the trace's output is hidden from them", () => {
    /** @scenario "A run that reads hidden content is skipped with no verdict" */
    it("skips a re-score that reads the output, with a reason and no verdict", async () => {
      const { service, evaluate } = buildService();

      const outcome = await service.rescoreTrace({
        input: { ...run, settings: {}, mappings: MAPS_BOTH },
        protections,
      });

      expect(outcome).toEqual({ status: "skipped", details: HIDDEN_CONTENT_SKIP_DETAILS });
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "A run that reads hidden content is skipped with no verdict" */
    it("skips a re-score whose evaluator reads the output by default", async () => {
      const { service, evaluate } = buildService();

      const outcome = await service.rescoreTrace({
        input: { ...run, settings: {}, mappings: null },
        protections,
      });

      expect(outcome).toMatchObject({ status: "skipped", details: HIDDEN_CONTENT_SKIP_DETAILS });
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "A run that reads hidden content is skipped with no verdict" */
    it("settles a preview of an unsaved evaluation as skipped, handing on no input", async () => {
      const { service } = buildService();

      const [previewed] = await withMappedInputs({
        deps: {
          execution: service,
          traces: createApiFixture<TraceApi>({ resolveViewerProtections: async () => protections }),
        },
        projectId: run.projectId,
        userId: "user-1",
        level: "trace",
        mapped: { evaluatorType: codeRun.evaluatorType, mappings: MAPS_BOTH },
        hasVariables: false,
        traces: [{ traceId: run.traceId, variables: {} }],
      });

      expect(previewed?.variables).toEqual({});
      expect(previewed?.mapped).toEqual({
        kind: "settled",
        result: { status: "skipped", details: HIDDEN_CONTENT_SKIP_DETAILS },
      });
    });

    /** @scenario "A run that reads only visible content still gets a verdict" */
    it("still judges an evaluator that reads only the input", async () => {
      const { service, evaluate } = buildService();

      const outcome = await service.rescoreTrace({
        input: { ...run, settings: {}, mappings: MAPS_INPUT },
        protections,
      });

      expect(outcome).toMatchObject({ status: "processed", inputs: { input: QUESTION } });
      expect(evaluate).toHaveBeenCalledTimes(1);
    });
  });

  /** @scenario "A run that reads only visible content still gets a verdict" */
  it("judges an answer a person wrote like the placeholder", async () => {
    const { service } = buildService({ output: { text: PLACEHOLDER, isTool: false } });

    const outcome = await service.rescoreTrace({
      input: { ...run, settings: {}, mappings: MAPS_BOTH },
      protections,
    });

    expect(outcome).toMatchObject({ status: "processed", inputs: { output: PLACEHOLDER } });
  });

  /** @scenario "Hidden content in mapped steps or in a conversation's other turns skips the run" */
  it("skips a mapping of the spans only where a step is hidden", async () => {
    const hidden = buildService({ output: SAID, stepOutput: FROM_TOOL });
    const shown = buildService({ output: SAID });
    const input = { ...codeRun, mappings: MAPS_SPANS, protections };

    expect(await hidden.service.readInputs(input)).toEqual(SKIPPED);
    expect(await shown.service.readInputs(input)).toMatchObject({ kind: "built" });
  });

  /** @scenario "Hidden content in mapped steps or in a conversation's other turns skips the run" */
  it("skips a conversation only where another of its turns is hidden", async () => {
    const hidden = buildService({ output: SAID, otherTurn: FROM_TOOL });
    const shown = buildService({ output: SAID });
    const input = { ...codeRun, mappings: MAPS_THREAD, protections };

    expect(await hidden.service.readInputs(input)).toEqual(SKIPPED);
    expect(await shown.service.readInputs(input)).toMatchObject({ kind: "built" });
  });
});

describe("given a member who may not see system instructions", () => {
  /** @scenario "Hidden system instructions are left out of a judge's context" */
  it("hands the judge the texts without the instructions", async () => {
    const { service } = buildService({ output: SAID });

    const inputs = await service.readInputs({
      ...codeRun,
      mappings: MAPS_BOTH,
      protections: viewer({ system: false }),
    });

    expect(inputs).toMatchObject({
      kind: "built",
      data: { data: { input: QUESTION, output: SAID.text } },
      systemInstructions: "",
    });
  });
});

describe("given a run nothing is hidden from", () => {
  /** @scenario "A background evaluation reads a trace once, in full" */
  it.each([
    ["no member asked for", {}],
    ["asked for by a member who sees everything", { protections: viewer({}) }],
  ])("reads the trace once and hands on all of it when %s", async (_who, reader) => {
    const { service, readTracesWithSpans } = buildService();

    const inputs = await service.readInputs({ ...codeRun, mappings: MAPS_BOTH, ...reader });

    expect(inputs).toMatchObject({
      kind: "built",
      data: { data: { input: QUESTION, output: TOOL_RESULT } },
      systemInstructions: INSTRUCTIONS,
    });
    expect(readTracesWithSpans).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A background evaluation reads a trace once, in full" */
  it("scores a background run on text hidden from some members", async () => {
    const { service, evaluate } = buildService();

    const result = await service.executeForTrace({ ...run, settings: null, mappings: MAPS_BOTH });

    expect(result.status).toBe("processed");
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});
