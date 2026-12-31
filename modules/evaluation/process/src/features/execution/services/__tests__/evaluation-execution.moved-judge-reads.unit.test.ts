/**
 * @vitest-environment node
 * What the judge of an older check is sent, before the upgrade moves the check and after.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import {
  type EvaluatorApi,
  LANGUAGE_DETECTION,
  readRetiredEvaluator,
  retiredEvaluatorTypes,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { guardrailDataOf } from "../../../../rules/guardrail-call.rules.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

const MODEL = "openai/gpt-6-luna";
const FRENCH = { check_for: "output_matches_language", expected_language: "FR" };
const TEXTS = {
  input: "Waar is mijn bestelling?",
  output: "Votre commande arrive demain.",
  contexts: ["Orders ship in two days."],
  expected_output: "Votre commande arrive demain.",
};
const CONVERSATION = [{ input: TEXTS.input, output: TEXTS.output }];

const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {
    thread_id: "thread-1",
    expected_output: TEXTS.expected_output,
    contexts: TEXTS.contexts,
    conversation: "Hoi. Bonjour.",
  },
  timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
  input: { value: TEXTS.input },
  output: { value: TEXTS.output },
  spans: [
    {
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      input: {
        type: "chat_messages",
        value: [
          { role: "system", content: "You are the agent of a shop. Reply in French." },
          { role: "user", content: TEXTS.input },
        ],
      },
      output: { type: "text", value: TEXTS.output },
      timestamps: { started_at: 1_000, finished_at: 2_000 },
    },
  ],
};

const ALL_MAPPED = {
  mapping: {
    input: { source: "input" },
    output: { source: "output" },
    contexts: { source: "metadata", key: "contexts" },
    expected_output: { source: "metadata", key: "expected_output" },
    conversation: { source: "metadata", key: "conversation" },
  },
  expansions: [],
} as never;

function verdictFor(schema: z.ZodType, categories: string[]): unknown {
  return [
    { reasoning: "Read.", result: true },
    ...categories.map((label) => ({ reasoning: "Read.", label })),
  ].find((shape) => schema.validate(shape));
}

/** The evaluators as they run on the hosted product, and what each model call was sent. */
function setup({ writtenFor, isSaas = true }: { writtenFor: string[]; isSaas?: boolean }) {
  const sent: string[] = [];
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: ({ result }) => result,
    findRetiredTypes: async () => writtenFor,
  });
  const models = createApiFixture<ModelProviderApi>({
    resolveDecisionModel: async () => ({ kind: "langwatch" }),
    listDecisionModelsForProject: async () => [],
    assertEvaluatorModelEnabled: async () => {},
    getExecutionProviders: async () => ({}),
    judgeStructured: async ({ schema, model = MODEL, messages, system }) => {
      sent.push(JSON.stringify({ model, system, messages }));
      const object = schema.parse(verdictFor(schema, ["other", "neutral"]));
      const usage = {
        inputTokens: 80,
        outputTokens: 8,
        reasoningTokens: 0,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
      };
      return { object, model, usage, costUsd: 0 };
    },
  });
  const service = EvaluationExecutionService.create({
    decisionModels: models,
    projectModels: { findModelToCall: async () => MODEL },
    isSaas,
    modelEnvResolver: {
      resolveForEvaluator: async ({ evaluator }) => ({
        env: Object.fromEntries((evaluator?.envVars ?? []).map((name) => [name, "set"])),
        headers: {},
      }),
    },
    llmJudge: EvaluationLlmJudgeService.create({
      models,
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects,
      evaluators,
      media: judgeFiles(),
      hasLangevals: true,
    }),
    comparisons: createApiFixture(),
    traces: createApiFixture<TraceApi>({
      readTracesWithSpans: async () => [TRACE],
      readThreadsTraces: async () => [TRACE],
    }),
    runs: { findTraceEvaluations: async () => [] },
    authz: createApiFixture(),
    spanDigest: { format: async () => "THE WHOLE TRACE", formatThread: async () => "THE THREAD" },
    langevalsClient: createApiFixture(),
    evaluators,
    workflowExecutor: createApiFixture(),
    judges: createApiFixture(),
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
    editorFlag: { isOn: async () => true },
  });
  return { service, sent };
}

type Saved = { evaluatorType: string; settings: Record<string, unknown> };
type Run = (input: { service: EvaluationExecutionService; saved: Saved }) => Promise<unknown>;

/** The check by its old id, and the judge the upgrade writes for it. */
function savedOf(retiredType: string, settings: Record<string, unknown>) {
  const read = readRetiredEvaluator({ evaluatorType: retiredType, settings });
  if (read.kind !== "retired") throw new Error("expected a retired check");
  const judge = read.judgeOn({ model: MODEL, kind: "llm_judge" });
  return {
    before: { evaluatorType: retiredType, settings: { ...settings, model: MODEL } },
    after: { evaluatorType: judge.evaluatorType, settings: judge.settings },
  };
}

const lineage = { projectId: "project-1", evaluatorId: "evaluator-1", evaluatorVersion: 2 };
const online =
  (mappings: MappingState | null): Run =>
  ({ service, saved }) =>
    service.executeForTrace({
      ...lineage,
      ...saved,
      traceId: "trace-1",
      mappings,
      monitor: { id: "monitor-1", isGuardrail: false },
    });
const called: Run = ({ service, saved }) =>
  service.executeForData({
    ...lineage,
    ...saved,
    data: {
      type: "default",
      data: { ...TEXTS, conversation: JSON.stringify(CONVERSATION) },
    },
  });
const guarded: Run = ({ service, saved }) =>
  service.executeForData({
    ...lineage,
    ...saved,
    isGuardrail: true,
    data: guardrailDataOf({
      checkType: saved.evaluatorType,
      settings: saved.settings,
      sent: { ...TEXTS, conversation: CONVERSATION },
    }),
  });

const PATHS: [string, Run][] = [
  ["online, with every field mapped", online(ALL_MAPPED)],
  ["online, with no saved mapping", online(null)],
  ["called with every field", called],
  ["as a guardrail, with every field", guarded],
];
const CHECKS: [string, string, Record<string, unknown>][] = [
  ...retiredEvaluatorTypes().map((type): [string, string, Record<string, unknown>] => [
    type,
    type,
    {},
  ]),
  [`${LANGUAGE_DETECTION} for French`, LANGUAGE_DETECTION, FRENCH],
  ["langevals/similarity of the input", "langevals/similarity", { field: "input", value: "Hi" }],
];
/** Without a mapping nothing gives a conversation, before the move or after. */
const hasNothingToRead = (type: string, path: string) =>
  type === "langevals/query_resolution" && path === "online, with no saved mapping";

describe("what the judge of an older check is sent", () => {
  const cases = CHECKS.flatMap(([name, type, settings]) =>
    PATHS.filter(([path]) => !hasNothingToRead(type, path)).map(
      ([path, run]) => [name, path, { type, settings, run }] as const,
    ),
  );

  /** @scenario "A moved check is sent the fields its check was sent" */
  it.each(cases)("%s, %s: is the same after the move", async (_name, _path, check) => {
    const { type, settings, run } = check;
    const { before, after } = savedOf(type, settings);
    // The hosted product never judged with it, before or after.
    const isSaas = type !== "openai/moderation";
    const old = setup({ writtenFor: [], isSaas });
    const moved = setup({ writtenFor: [type], isSaas });

    await run({ service: old.service, saved: before });
    await run({ service: moved.service, saved: after });

    expect(old.sent).toHaveLength(1);
    expect(moved.sent).toEqual(old.sent);
    // The question names every field that is sent, so no other one reaches the judge.
    expect(moved.sent[0]).not.toMatch(/# (Input|Output|Contexts)|THE WHOLE TRACE|agent of a shop/);
  });

  /** @scenario "A moved check is sent the fields its check was sent" */
  it.each(PATHS)("%s: an input in Dutch stays out of a check for French", async (_path, run) => {
    const { after } = savedOf(LANGUAGE_DETECTION, FRENCH);
    const { service, sent } = setup({ writtenFor: [LANGUAGE_DETECTION] });

    await run({ service, saved: after });

    expect(sent).toEqual([expect.stringContaining(TEXTS.output)]);
    expect(sent[0]).not.toContain(TEXTS.input);
  });

  /** @scenario "A moved evaluation of a conversation saves with another model" */
  it("reads the same conversation once a member picks another model", async () => {
    const type = "langevals/query_resolution";
    const { after } = savedOf(type, {});
    const other = { ...after, settings: { ...after.settings, model: "openai/gpt-5-mini" } };
    const conversation = { type: "thread", source: "formatted_traces" };
    const run = online({ mapping: { conversation }, expansions: [] } as never);
    const { service, sent } = setup({ writtenFor: [type] });

    await run({ service, saved: after });
    await run({ service, saved: other });

    expect(sent[0]).toContain("THE THREAD");
    expect(sent[1]).toBe(sent[0]?.replace(MODEL, "openai/gpt-5-mini"));
  });

  /** @scenario "A moved check whose question a member changed reads as any LLM judge" */
  it.each(PATHS)(
    "%s: a judge with a question of its own reads the rest too",
    async (_path, run) => {
      const { after } = savedOf(LANGUAGE_DETECTION, FRENCH);
      const { service, sent } = setup({ writtenFor: [] });

      await run({ service, saved: after });

      expect(sent[0]).toMatch(/# Input/);
    },
  );
});
