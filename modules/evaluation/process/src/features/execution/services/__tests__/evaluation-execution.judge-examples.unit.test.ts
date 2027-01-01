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
import { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const PROMPT = "Return false when the reply is rude";
const LLM = "openai/gpt-6-luna";
type JudgeType = "langevals/llm_boolean" | "langevals/llm_score" | "langevals/llm_category";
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

function buildService({ flag = true, output }: { flag?: boolean; output?: string } = {}) {
  const judged = output === undefined ? trace : { ...trace, output: { value: output } };
  const listed = { items: [{ item: "It is on its way", reason: "Fine", passes: true }] };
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
    const answers = [{ result: true }, { score: 1 }, { label: "polite" }, listed];
    const [object] = answers.flatMap((answer) => {
      const read = input.schema.safeParse({ reasoning: "Fine", ...answer });
      return read.success ? [read.data] : [];
    });
    return { object, model: LLM, usage, costUsd: 0 };
  };
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    traces: { readTracesWithSpans: async () => [judged], readThreadsTraces: async () => [] },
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
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
    llmJudge: EvaluationLlmJudgeService.create({
      models: createApiFixture<ModelProviderApi>({
        judgeStructured: judgeStructured as ModelProviderApi["judgeStructured"],
        assertEvaluatorModelEnabled: async () => {},
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => flag }),
      projects,
      evaluators,
      media: judgeFiles(),
    }),
  });
  const judgeWith = (
    engine: EvaluatorEngine,
    settings: Record<string, unknown> = {},
    evaluatorType: JudgeType = "langevals/llm_boolean",
  ) =>
    service.execute({
      projectId: "proj-1",
      traceId: "trace-1",
      evaluatorType,
      settings: {
        model: engine.kind === "decision" ? INSTANT_EVAL_JUDGE_MODEL_ID : LLM,
        prompt: PROMPT,
        ...settings,
      },
      mappings: null,
      monitor: { id: "monitor-1", isGuardrail: false, engine },
    });
  const testDraft = (engine: EvaluatorEngine) =>
    EvaluationVerdictRunService.create({ execution: service }).runDraft({
      projectId: "proj-1",
      evaluatorType: "langevals/llm_boolean",
      // What an online run without mappings hands the judge.
      data: { type: "default", data: { output: trace.output?.value } },
      settings: {
        model: engine.kind === "decision" ? INSTANT_EVAL_JUDGE_MODEL_ID : LLM,
        prompt: PROMPT,
      },
      engine,
    });
  return { judgeWith, testDraft, asked, decided };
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

  describe("given an LLM judge that skips content over its limit", () => {
    /** @scenario Examples take nothing of a limit that skips */
    it("judges content just under the limit, with its example", async () => {
      const { judgeWith, asked } = buildService({ output: "word ".repeat(300) });
      const settings = { prompt: "Judge {{output}}", max_tokens: 380, over_max_tokens: "skip" };

      const result = await judgeWith(llmJudge([example()]), settings);

      expect(result).toMatchObject({ status: "processed" });
      expect(asked[0]?.messages.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
    });
  });

  describe("given an LLM judge that answers with a list", () => {
    /** @scenario A list judge is not shown answers it cannot give */
    it("sends no example, whose answer would be a score", async () => {
      const { judgeWith, asked } = buildService();
      const engine: EvaluatorEngine = {
        kind: "llm_judge",
        resultType: "score",
        examples: [example({ expected: { score: 1 } })],
      };

      const result = await judgeWith(engine, { score_from_list: "share" }, "langevals/llm_score");

      expect(result).toMatchObject({ status: "processed", score: 1 });
      expect(asked[0]?.messages.map(({ role }) => role)).toEqual(["user"]);
    });
  });

  describe("given a judge with a corrected example, tested before it is saved", () => {
    /** @scenario A tested draft reads its examples as an online run does */
    it("asks an LLM judge what an online run asks it", async () => {
      const { judgeWith, testDraft, asked } = buildService();

      await judgeWith(llmJudge([example()]));
      await testDraft(llmJudge([example()]));

      expect(answersIn(asked[1])).toEqual([{ reasoning: "It mocks the customer", result: false }]);
      expect(asked[1]?.messages).toEqual(asked[0]?.messages);
    });

    /** @scenario A tested draft reads its examples as an online run does */
    it("asks a decision model what an online run asks it", async () => {
      const { judgeWith, testDraft, decided } = buildService();

      await judgeWith(decision([example()]));
      await testDraft(decision([example()]));

      expect(decided[1]?.questions[0]?.instructions).toContain("# Output\nTry looking harder.");
      expect(decided[1]?.questions).toEqual(decided[0]?.questions);
    });
  });

  describe("given judges that score or pick a label", () => {
    const scored = example({ expected: { score: 1 } });
    const labelled = example({ expected: { label: "rude" }, note: "" });
    const categories = ["polite", "rude"].map((name) => ({ name, description: "" }));

    /** @scenario A judge that scores or picks a label reads its examples as such */
    it("answers an LLM judge's example with its score", async () => {
      const { judgeWith, asked } = buildService();
      const engine = { kind: "llm_judge", resultType: "score", examples: [scored] } as const;

      await judgeWith({ ...engine, examples: [scored] }, {}, "langevals/llm_score");

      expect(answersIn(asked[0])).toEqual([{ reasoning: "It mocks the customer", score: 1 }]);
    });

    /** @scenario A judge that scores or picks a label reads its examples as such */
    it("answers an LLM judge's example with its label, and says who corrected it", async () => {
      const { judgeWith, asked } = buildService();

      await judgeWith(
        { kind: "llm_judge", resultType: "category", examples: [labelled] },
        { categories },
        "langevals/llm_category",
      );

      expect(answersIn(asked[0])).toEqual([
        { reasoning: "Corrected by a reviewer.", label: "rude" },
      ]);
    });

    /** @scenario A judge that scores or picks a label reads its examples as such */
    it("writes a decision model's example with its label", async () => {
      const { judgeWith, decided } = buildService();

      await judgeWith(
        { kind: "decision", resultType: "category", examples: [labelled] },
        { categories },
        "langevals/llm_category",
      );

      expect(decided[0]?.questions[0]?.instructions).toContain(
        "# Answer\nrude\n\n# Why\nCorrected by a reviewer.",
      );
    });

    /** @scenario A decision model reads a score example on the scale it is asked on */
    it.each([
      { range: {}, score: 1, asked: 10 },
      { range: { min: 0, max: 1 }, score: 0, asked: 1 },
      { range: { min: 1, max: 5 }, score: 4, asked: 4 },
    ])("asks score $score of $range as $asked", async ({ range, score, asked }) => {
      const { judgeWith, decided } = buildService();
      const engine: EvaluatorEngine = {
        kind: "decision",
        resultType: "score",
        examples: [example({ expected: { score } })],
      };

      await judgeWith(engine, range, "langevals/llm_score");

      expect(decided[0]?.questions[0]?.instructions).toContain(`# Answer\n${asked}\n`);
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
