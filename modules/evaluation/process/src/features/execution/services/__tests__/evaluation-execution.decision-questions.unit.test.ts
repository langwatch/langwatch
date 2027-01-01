/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { MemoryEvaluationInstantEvalResultsChannel } from "../../../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { evaluatorDataOfVariables } from "../../../../rules/evaluation-dispatch.rules.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";
import { EvaluationMonitorJudgmentsService } from "../evaluation-monitor-judgments.service.ts";

const PROJECT_ID = "proj-1";
const PROMPT = "Return false when the order was handled wrongly";
const REASONS = [
  { name: "wrong_order", description: "The agent changed the wrong order" },
  { name: "no_refund", description: "The agent promised a refund it cannot give" },
  { name: "rude", description: "The agent was rude" },
];
const TONE = { id: "tone", kind: "boolean", instructions: "Is the reply polite?" } as const;
const ASKING: EvaluatorEngine = {
  kind: "decision",
  resultType: "pass_fail",
  questions: [TONE],
  reasons: { options: REASONS, askWhen: "fail" },
};

function buildTrace(): Trace {
  return {
    trace_id: "trace-1",
    project_id: PROJECT_ID,
    metadata: {},
    input: { value: "Cancel order 12" },
    output: { value: "I cancelled order 13 for you." },
    timestamps: { started_at: Date.now(), inserted_at: Date.now(), updated_at: Date.now() },
    spans: [],
  };
}

type Judge = InstantEvalJudgeApi["judge"];

function answering(verdicts: InstantEvalVerdict[]): Judge {
  return async () => ({
    outcome: "judged",
    judgement: { verdicts, inputTokens: 400, isTextTruncated: false },
    priceUsd: 0.0001,
  });
}

const FAILED_WRONG_ORDER: InstantEvalVerdict[] = [
  { questionId: "judge", probability: 0.1 },
  { questionId: "tone", probability: 0.8 },
  { questionId: "reason", label: "wrong_order", probabilities: { wrong_order: 0.7 } },
];

function buildService({
  judge = answering(FAILED_WRONG_ORDER),
  flag = async () => true,
  keptVerdicts = false,
}: {
  judge?: Judge;
  flag?: () => Promise<boolean>;
  keptVerdicts?: boolean;
} = {}) {
  const calls: InstantEvalJudgeCall[] = [];
  const judgeSpy: Judge = async (input) => {
    calls.push(input);
    return judge(input);
  };
  const isEnabled = vi.fn(async (key: string) => {
    if (key === "release_online_evaluations_editor") return flag();
    return keptVerdicts;
  });
  const flags = createApiFixture<FeatureFlagApi>({ isEnabled });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const results = MemoryEvaluationInstantEvalResultsChannel.create();
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    traces: {
      readTracesWithSpans: vi.fn().mockResolvedValue([buildTrace()]),
      readThreadsTraces: vi.fn().mockResolvedValue([]),
    },
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    spanDigest: { format: vi.fn().mockResolvedValue(""), formatThread: vi.fn() },
    modelEnvResolver: { resolveForEvaluator: vi.fn().mockResolvedValue({ env: {}, headers: {} }) },
    langevalsClient: {
      evaluate: () => {
        throw new Error("a decision model judge never reaches langevals");
      },
    },
    evaluators,
    workflowExecutor: {
      run: () => {
        throw new Error("no workflow runs here");
      },
    },
    judges: { judge: judgeSpy, routedSearchCall: async () => ({ outcome: "unrouted" }) },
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
    monitorJudgments: EvaluationMonitorJudgmentsService.create({ results, flags }),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      media: judgeFiles(),
      models: createApiFixture<ModelProviderApi>(),
      flags,
      projects,
      evaluators,
    }),
  });
  return { service, calls, results };
}

const run = (engine: EvaluatorEngine | null) => ({
  projectId: PROJECT_ID,
  traceId: "trace-1",
  evaluatorType: "langevals/llm_boolean",
  settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: PROMPT },
  mappings: null,
  monitor: { id: "monitor-1", isGuardrail: false, engine },
});

const questionIdsOf = (call: InstantEvalJudgeCall | undefined) =>
  call?.questions.map(({ id }) => id);

describe("Feature: A decision model judge asks several questions in one request", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    describe("when a judge with a tone question and three reasons evaluates a trace", () => {
      /** @scenario The extra questions and the reason question ride the verdict question's request */
      it("calls Instant Evals once with the verdict, tone and reason questions", async () => {
        const { service, calls } = buildService();

        await service.execute(run(ASKING));

        expect(calls).toHaveLength(1);
        expect(questionIdsOf(calls[0])).toEqual(["judge", "tone", "reason"]);
        const reason = calls[0]?.questions[2];
        expect(reason?.kind === "category" && reason.options.map(({ name }) => name)).toEqual([
          "wrong_order",
          "no_refund",
          "rude",
          "other",
        ]);
        expect(reason?.instructions).toContain(PROMPT);
      });

      /** @scenario A failed run records the reason the judge picked */
      it("carries the reason the judge picked on the failed result", async () => {
        const { service } = buildService();

        const result = await service.execute(run(ASKING));

        expect(result).toMatchObject({ status: "processed", passed: false, reason: "wrong_order" });
      });

      /** @scenario The verdict question alone decides the verdict; the extra answers go to the details */
      it("passes on the verdict question and writes the tone answer to the details", async () => {
        const { service } = buildService({
          judge: answering([
            { questionId: "judge", probability: 0.9 },
            { questionId: "tone", probability: 0.2 },
            { questionId: "reason", label: "rude" },
          ]),
        });

        const result = await service.execute(run(ASKING));

        expect(result).toMatchObject({ status: "processed", passed: true, score: 1 });
        expect(result.details?.split("\n\n").at(-1)).toBe(
          "Is the reply polite?\nAnswer: false, 80% confident",
        );
        expect(result.details?.startsWith(`${PROMPT}\nAnswer: true`)).toBe(true);
      });
    });

    describe("when a stored judge scores a question from 0 to 100", () => {
      const wide = { min: 0, max: 100 };
      const effort = { id: "effort", kind: "score", instructions: "How much effort?" } as const;
      const stored: EvaluatorEngine = {
        kind: "decision",
        resultType: "pass_fail",
        questions: [{ ...effort, range: wide }],
      };

      /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
      /** @scenario "No request asks a score question on more than ten levels" */
      it("asks it on ten levels and writes the answer on its own range", async () => {
        const { service, calls } = buildService({
          judge: answering([
            { questionId: "judge", probability: 0.9 },
            { questionId: "effort", score: 5.5 },
          ]),
        });

        const result = await service.execute(run(stored));

        expect(calls[0]?.questions[1]).toEqual({ ...effort, range: { min: 1, max: 10 } });
        expect(result).toMatchObject({ status: "processed", passed: true });
        expect(result.details?.split("\n\n").at(-1)).toBe("How much effort?\nAnswer: 50");
      });
    });

    describe("when a decision judge with no questions or reasons, or a run with no monitor, runs", () => {
      /** @scenario Only a monitor's decision engine asks extra questions */
      it("asks the verdict question alone", async () => {
        const { service, calls } = buildService();

        await service.execute(run({ kind: "decision", resultType: "pass_fail" }));
        await service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType: "langevals/llm_boolean",
          data: { type: "default", data: { input: "a", output: "b" } },
          settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: PROMPT },
        });

        expect(calls.map(questionIdsOf)).toEqual([["judge"], ["judge"]]);
      });
    });

    describe("when the monitor keeps its Instant Evals verdicts", () => {
      /** @scenario A run with extra questions is judged afresh, and its verdict is still kept */
      it("judges each run, and keeps the verdict the first run judged", async () => {
        const { service, calls, results } = buildService({ keptVerdicts: true });

        const first = await service.execute(run(ASKING));
        const second = await service.execute(run(ASKING));
        const verdictOnly = await service.execute(
          run({ kind: "decision", resultType: "pass_fail" }),
        );

        expect(calls).toHaveLength(2);
        expect(second).toMatchObject({ reason: "wrong_order" });
        expect(first).toEqual(second);
        expect(results.calls.map(({ operation }) => operation)).toEqual([
          "find",
          "keep",
          "find",
          "find",
        ]);
        expect(verdictOnly).toMatchObject({ status: "processed", passed: false });
        expect(verdictOnly.reason).toBeUndefined();
      });
    });

    describe("when the questions leave no room for the trace's text", () => {
      /** @scenario Questions that leave no room for text skip the run instead of judging nothing */
      it("sends no request and skips the run as input too large", async () => {
        const { service, calls } = buildService();
        const description = "界".repeat(500);
        const huge = (id: string) => ({
          id,
          kind: "category" as const,
          instructions: "界".repeat(2_000),
          options: Array.from({ length: 20 }, (_, i) => ({ name: `o${i}`, description })),
        });

        const result = await service.execute(run({ ...ASKING, questions: [huge("a"), huge("b")] }));

        expect(calls).toHaveLength(0);
        expect(result.status).toBe("skipped");
        expect(JSON.stringify(result)).toContain("classifier_input_too_large");
        expect(result.reason).toBe("classifier_input_too_large");
      });
    });

    describe("when Instant Evals refuses the request", () => {
      /** @scenario A run the judge did not answer records its cause, no judge reason code and no extra lines */
      it("returns the refusal as an error naming its cause", async () => {
        const { service } = buildService({
          judge: async () => ({
            outcome: "refused",
            code: "instant_eval_free_budget_exhausted",
            message: "The free budget is spent.",
          }),
        });

        const result = await service.execute(run(ASKING));

        expect(result.status).toBe("error");
        expect(result.reason).toBe("evaluator_free_evals_used_up");
      });

      /** @scenario A run the judge did not answer records its cause, no judge reason code and no extra lines */
      it("returns a classifier skip naming its code, with no extra lines", async () => {
        const { service } = buildService({
          judge: async () => ({
            outcome: "judged",
            judgement: {
              verdicts: [],
              skippedReason: "classifier_input_too_large",
              inputTokens: 0,
              isTextTruncated: false,
            },
            priceUsd: 0,
          }),
        });

        const result = await service.execute(run(ASKING));

        expect(result.status).toBe("skipped");
        expect(result.reason).toBe("classifier_input_too_large");
        expect(result.details).not.toContain("tone");
      });
    });
  });

  describe("given a project with release_online_evaluations_editor off", () => {
    /** @scenario The flag off asks the verdict question alone */
    it("asks the verdict question alone and carries no reason", async () => {
      const { service, calls } = buildService({ flag: async () => false });

      const result = await service.execute(run(ASKING));

      expect(questionIdsOf(calls[0])).toEqual(["judge"]);
      expect(result.reason).toBeUndefined();
    });
  });

  describe("given a project whose release_online_evaluations_editor flag read fails", () => {
    /** @scenario A flag that cannot be read asks the verdict question alone */
    it("asks the verdict question alone and still judges", async () => {
      const { service, calls } = buildService({
        flag: async () => {
          throw new Error("flag store unreachable");
        },
      });

      const result = await service.execute(run(ASKING));

      expect(questionIdsOf(calls[0])).toEqual(["judge"]);
      expect(result.status).toBe("processed");
    });
  });
});

describe("Feature: A conversation-level decision judge reads the transcript", () => {
  describe("given a statement row holding the conversation as {{conversation}}", () => {
    /** @scenario "A decision judge reads the conversation its prompt names" */
    it("judges the transcript instead of skipping with nothing to judge", async () => {
      const { service, calls } = buildService({
        judge: answering([{ questionId: "judge", probability: 0.2 }]),
      });
      const transcript = "# Conversation `c-1`\n\n## Turn 1\n\n**User:**\n\nWhere is my order?";

      const result = await service.executeForData({
        projectId: PROJECT_ID,
        evaluatorType: "langevals/llm_boolean",
        data: evaluatorDataOfVariables({
          evaluatorType: "langevals/llm_boolean",
          variables: { TraceId: "trace-1", ConversationId: "c-1", conversation: transcript },
        }),
        settings: {
          model: INSTANT_EVAL_JUDGE_MODEL_ID,
          prompt: "Read {{conversation}}.\nAnswer true if the user got frustrated.",
        },
      });

      expect(result.status).toBe("processed");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.text).toContain("Where is my order?");
    });

    const categories = [
      { name: "resolved", description: "The agent did what the user came for." },
      { name: "not_resolved", description: "The user left without what they came for." },
    ];
    const judges = [
      { evaluatorType: "langevals/llm_boolean", settings: {}, answer: { probability: 0.9 } },
      { evaluatorType: "langevals/llm_score", settings: { min: 1, max: 5 }, answer: { score: 2 } },
      {
        evaluatorType: "langevals/llm_category",
        settings: { categories },
        answer: { label: "not_resolved", probabilities: { resolved: 0.1, not_resolved: 0.9 } },
      },
    ];
    const prompts = ["Read {{conversation}}.\nSay how it ended.", "Say how it ended."];
    const cases = judges.flatMap((judge) => prompts.map((prompt) => ({ ...judge, prompt })));

    /** @scenario "A decision judge never skips a conversation that has text" */
    it.each(cases)(
      "judges with $evaluatorType and the prompt $prompt",
      async ({ evaluatorType, settings, answer, prompt }) => {
        const { service, calls } = buildService({
          judge: answering([{ questionId: "judge", ...answer }]),
        });
        const conversation = "**User:**\n\nMijn bestelling is nog niet binnen.";

        const result = await service.executeForData({
          projectId: PROJECT_ID,
          evaluatorType,
          data: evaluatorDataOfVariables({
            evaluatorType,
            variables: { TraceId: "trace-1", ConversationId: "c-1", conversation },
          }),
          settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt, ...settings },
        });

        expect(result.status).toBe("processed");
        expect(calls[0]?.text).toContain("Mijn bestelling is nog niet binnen.");
      },
    );
  });
});
