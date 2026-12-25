/**
 * Language detection keeps its type and settings and asks a decision model (ADR-286): LangWatch
 * Instant, else the project's own decision model, else an error naming what to set up.
 * @see modules/evaluation/specs/language-detection.feature
 */
import {
  INSTANT_EVAL_LIMIT_REACHED_CODE,
  type GuardrailCheckDirection,
} from "@langwatch/evaluation-contract";
import {
  LANGUAGE_DETECTION_FAIL_ON,
  languageDetectionQuestionOf,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import {
  isOwnDecisionModelId,
  LANGWATCH_WRITTEN_MODEL_ID,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { Trace } from "@langwatch/trace-contract";

import { instantEvalJudgeOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import type { EvaluationJudgingService } from "./evaluation-judging.service.ts";
import type { EvaluationMonitorRun } from "./evaluation-monitor-judgments.service.ts";

type LanguageDetectionRun = {
  projectId: string;
  data: Readonly<Record<string, unknown>>;
  settings?: Record<string, unknown> | undefined;
  droppedCategories: string[];
  idempotencyKey?: string | undefined;
  guardrailDirection?: GuardrailCheckDirection | undefined;
  isGuardrail?: boolean | undefined;
  signal?: AbortSignal | undefined;
  monitor?: EvaluationMonitorRun | undefined;
  trace?: Pick<Trace, "trace_id" | "timestamps"> | undefined;
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
};

type EvaluationLanguageDetectionDeps = Readonly<{
  instantEvals: Pick<EvaluationJudgingService, "answer">;
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
}>;

/** LangWatch Instant did not answer because this project cannot use it, so its own model may. */
const INSTANT_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "classifier_not_configured",
  "instant_eval_free_budget_exhausted",
  INSTANT_EVAL_LIMIT_REACHED_CODE,
]);

export class EvaluationLanguageDetectionService {
  static create(deps: EvaluationLanguageDetectionDeps): EvaluationLanguageDetectionService {
    return new EvaluationLanguageDetectionService(deps);
  }

  private constructor(private readonly deps: EvaluationLanguageDetectionDeps) {}

  async run(run: LanguageDetectionRun): Promise<SingleEvaluationResult> {
    const question = languageDetectionQuestionOf(run.settings);
    const read: Record<string, unknown> = {};
    for (const field of question.reads) {
      if (isBlank(run.data[field])) {
        return { status: "skipped", details: `There is no ${field} to check the language of` };
      }
      read[field] = run.data[field];
    }
    const ask = { run, data: read, prompt: question.prompt };
    const answer = await this.#ask({ ...ask, model: LANGWATCH_WRITTEN_MODEL_ID });
    if (answer.status !== "error" || !INSTANT_UNAVAILABLE_CODES.has(answer.error_type)) {
      return verdictOf(answer);
    }
    const [model] = await this.#ownModels(run.projectId);
    return model === undefined ? answer : verdictOf(await this.#ask({ ...ask, model }));
  }

  async #ask({
    run,
    data,
    prompt,
    model,
  }: {
    run: LanguageDetectionRun;
    data: Record<string, unknown>;
    prompt: string;
    model: string;
  }): Promise<SingleEvaluationResult> {
    const settings = { model, prompt };
    const dispatch = instantEvalJudgeOf({ evaluatorType: "langevals/llm_boolean", settings });
    if (dispatch.kind !== "instant_eval") {
      throw new Error(`Language detection was asked of ${model}, which is no decision model`);
    }
    const { kind: _kind, ...judge } = dispatch;
    return this.deps.instantEvals.answer({ ...run, ...judge, data: { data }, settings });
  }

  /** The project's own decision models, in the order the editor offers them. */
  async #ownModels(projectId: string): Promise<string[]> {
    // A project already on its own model was just asked on it, so its error stands.
    const resolved = await this.deps.decisionModels.resolveDecisionModel({ projectId });
    if (resolved.kind !== "langwatch") return [];
    const models = await this.deps.decisionModels.listDecisionModelsForProject({ projectId });
    return models.map(({ value }) => value).filter(isOwnDecisionModelId);
  }
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

/** The question answers true for the wrong language; the check passes on the right one. */
function verdictOf(answer: SingleEvaluationResult): SingleEvaluationResult {
  if (answer.status !== "processed") return answer;
  const passed = !LANGUAGE_DETECTION_FAIL_ON.some((failing) => failing === String(answer.passed));
  return { ...answer, passed, score: passed ? 1 : 0, details: detailsOf({ answer, passed }) };
}

function detailsOf({
  answer,
  passed,
}: {
  answer: Extract<SingleEvaluationResult, { status: "processed" }>;
  passed: boolean;
}): string {
  const verdict = passed
    ? "The text is in the right language"
    : "The text is not in the right language";
  // The judge's line reads "Instant Evals: true, 97% confident"; its answer is said above.
  const judged = answer.details?.replace(/: (true|false), /, ": ");
  return judged ? `${verdict}. ${judged}` : `${verdict}.`;
}
