/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi, EvaluatorEngine, JudgeExample } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { decisionExamplesTextOf } from "../../../../rules/evaluation-judge-examples.rules.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

const PROMPT = "Return false when the reply is rude";
const LLM = "openai/gpt-6-luna";
type JudgeStructuredInput = Parameters<ModelProviderApi["judgeStructured"]>[0];

function example(overrides: Partial<JudgeExample> = {}): JudgeExample {
  return {
    annotationId: "annotation-1",
    variables: { input: "Where is my order?", output: "Try looking harder." },
    expected: { passed: false },
    note: "It mocks the customer",
    ...overrides,
  };
}

const trace = {
  trace_id: "trace-1",
  project_id: "proj-1",
  metadata: {},
  input: { value: "Can I get a refund?" },
  output: { value: "Yes, it is on its way." },
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [],
} as Trace;

function unreachable(): never {
  throw new Error("not reached here");
}

function buildService({ flag = true }: { flag?: boolean } = {}) {
  const asked: JudgeStructuredInput[] = [];
  const decided: InstantEvalJudgeCall[] = [];
  const judgeStructured = async (input: JudgeStructuredInput) => {
    asked.push(input);
    const usage = {
      inputTokens: 1,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 1,
      reasoningTokens: 0,
    };
    const object = input.schema.parse({ reasoning: "Fine", result: true });
    return { object, model: LLM, usage, costUsd: 0 };
  };
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const service = EvaluationExecutionService.create({
    traces: { readTracesWithSpans: async () => [trace], readThreadsTraces: async () => [] },
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unreachable },
    spanDigest: { format: vi.fn().mockResolvedValue(""), formatThread: vi.fn() },
    modelEnvResolver: { resolveForEvaluator: vi.fn().mockResolvedValue({ env: {}, headers: {} }) },
    langevalsClient: { evaluate: unreachable },
    evaluators,
    workflowExecutor: { run: unreachable },
    judges: {
      judge: async (input) => {
        decided.push(input);
        return {
          outcome: "judged",
          judgement: {
            verdicts: [{ questionId: "judge", probability: 0.9 }],
            inputTokens: 1,
            isTextTruncated: false,
          },
          priceUsd: 0,
        };
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    decisionModels: { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    installEnvironment: {},
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
    llmJudge: EvaluationLlmJudgeService.create({
      models: createApiFixture<ModelProviderApi>({
        judgeStructured: judgeStructured as ModelProviderApi["judgeStructured"],
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => flag }),
      projects,
      evaluators,
      media: judgeFiles(),
    }),
  });
  const judgeWith = (engine: EvaluatorEngine, settings: Record<string, unknown> = {}) =>
    service.execute({
      projectId: "proj-1",
      traceId: "trace-1",
      evaluatorType: "langevals/llm_boolean",
      settings: {
        model: engine.kind === "decision" ? INSTANT_EVAL_JUDGE_MODEL_ID : LLM,
        prompt: PROMPT,
        ...settings,
      },
      mappings: null,
      monitor: { id: "monitor-1", isGuardrail: false, engine },
    });
  return { judgeWith, asked, decided };
}

const llmJudge = (examples: JudgeExample[], failOn?: string[]): EvaluatorEngine => ({
  kind: "llm_judge",
  resultType: "pass_fail",
  ...(failOn ? { failOn } : {}),
  examples,
});
const decision = (examples: JudgeExample[]): EvaluatorEngine => ({
  kind: "decision",
  resultType: "pass_fail",
  examples,
});

const answersIn = (call: JudgeStructuredInput | undefined) =>
  (call?.messages ?? []).flatMap((message) =>
    message.role === "assistant" ? [JSON.parse(message.content) as unknown] : [],
  );

describe("Feature: A judge reads the results people corrected", () => {
  describe("given an LLM judge with a corrected example", () => {
    /** @scenario An LLM judge reads its examples before the result it judges */
    it("sends its text and corrected answer ahead of the trace", async () => {
      const { judgeWith, asked } = buildService();

      const result = await judgeWith(llmJudge([example()]));

      expect(result).toMatchObject({ status: "processed", passed: true });
      const messages = asked[0]?.messages ?? [];
      expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
      expect(JSON.stringify(messages[0])).toContain("Try looking harder.");
      expect(answersIn(asked[0])).toEqual([{ reasoning: "It mocks the customer", result: false }]);
      expect(JSON.stringify(messages[2])).toContain("Yes, it is on its way.");
    });

    /** @scenario An example's answer follows which answer the judge fails on */
    it("answers true when the judge fails on true", async () => {
      const { judgeWith, asked } = buildService();

      await judgeWith(llmJudge([example()], ["true"]));

      expect(answersIn(asked[0])).toEqual([{ reasoning: "It mocks the customer", result: true }]);
    });
  });

  describe("given an LLM judge with little room and several long examples", () => {
    /** @scenario Examples take at most a quarter of what a judge can read */
    it("sends the newest that fit in a quarter of it, oldest first", async () => {
      const { judgeWith, asked } = buildService();
      const long = ["first", "second", "third", "fourth"].map((note) =>
        example({ annotationId: note, note, variables: { output: "word ".repeat(400) } }),
      );

      // A quarter of 4,800 tokens is 1,200: room for two examples of about 510 each.
      await judgeWith(llmJudge(long), { max_tokens: 4_800 });

      expect(answersIn(asked[0])).toEqual([
        { reasoning: "third", result: false },
        { reasoning: "fourth", result: false },
      ]);
      expect(JSON.stringify(asked[0]?.messages.at(-1))).toContain("Yes, it is on its way.");
    });
  });

  describe("given a decision model judge with a corrected example", () => {
    /** @scenario A decision model judge reads its examples in its question */
    it("asks its question with the example after the instructions", async () => {
      const { judgeWith, decided } = buildService();

      await judgeWith(decision([example()]));

      const instructions = decided[0]?.questions[0]?.instructions ?? "";
      expect(instructions.startsWith(PROMPT)).toBe(true);
      expect(instructions).toContain("# Output\nTry looking harder.");
      expect(instructions).toContain("# Answer\nfalse\n\n# Why\nIt mocks the customer");
    });

    /** @scenario Examples take at most a quarter of what a judge can read */
    it("counts an example as the request carries it, its escapes included", () => {
      const quoted = example({ variables: { output: '"'.repeat(300) }, note: "" });
      const textIn = (roomBytes: number) =>
        decisionExamplesTextOf({
          engine: { kind: "decision", resultType: "pass_fail", examples: [quoted] },
          roomBytes,
          askedScoreOf: (score) => score,
        });

      const whole = textIn(100_000);
      const carried = JSON.stringify(whole).length - 2;
      expect(carried).toBeGreaterThan(whole.length + 300);
      expect(textIn(carried * 4)).toBe(whole);
      expect(textIn((carried - 1) * 4)).toBe("");
    });

    describe("when online evaluations are off", () => {
      /** @scenario Examples are read only while online evaluations are on */
      it("asks the instructions alone", async () => {
        const { judgeWith, decided } = buildService({ flag: false });

        await judgeWith(decision([example()]));

        expect(decided[0]?.questions[0]?.instructions).toBe(PROMPT);
      });
    });
  });
});
