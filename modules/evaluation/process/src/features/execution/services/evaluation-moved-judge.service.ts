/**
 * A saved judge the upgrade wrote for a retired evaluator: a run without a field that evaluator
 * required is refused as it was, one saved without a model asks the project's own, and one whose
 * question no member changed is sent what its check sent.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { hasMappingEntries, type MappingState } from "@langwatch/dataset-contract";
import { EvaluatorMissingFieldError } from "@langwatch/evaluation-contract";
import {
  type EvaluatorApi,
  isLlmJudgeEvaluator,
  judgeTextOf,
  mayBeRetiredQuestion,
  retiredEvaluatorDefinitions,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";

import { unmappedFieldMessageOf } from "../../../rules/evaluation-empty-field.rules.ts";
import {
  dataAsBeforeMove,
  movedJudgeReadingOf,
  NOTHING_BESIDE_ITS_QUESTION,
  unreadJudgeNamesOf,
} from "../../../rules/evaluation-moved-judge.rules.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";
import {
  type EvaluationRetiredEvaluatorService,
  NO_MODEL_TO_ASK,
} from "./evaluation-retired-evaluator.service.ts";

export type EvaluationMovedJudgeDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findRetiredTypes">;
  retired: Pick<EvaluationRetiredEvaluatorService, "projectModelOf">;
  editorFlag?: { isOn(projectId: string): Promise<boolean> } | undefined;
}>;

/** What tells whether a run asks a question the upgrade wrote. */
type AskedQuestion = Pick<
  RunEvaluationParams,
  "projectId" | "evaluatorId" | "evaluatorVersion" | "evaluatorType" | "settings"
>;

/** The run with what its check was sent before the upgrade moved it, and nothing beside it. */
function runAsBeforeMove(run: RunEvaluationParams): RunEvaluationParams {
  const data = dataAsBeforeMove({ prompt: judgeTextOf(run.settings), data: run.data });
  return { ...run, ...NOTHING_BESIDE_ITS_QUESTION, data };
}

function guardsOrReadsTrace({
  isGuardrail,
  guardrailDirection,
  trace,
}: Pick<RunEvaluationParams, "isGuardrail" | "guardrailDirection" | "trace">): boolean {
  return isGuardrail === true || guardrailDirection !== undefined || trace !== undefined;
}

export class EvaluationMovedJudgeService {
  static create(deps: EvaluationMovedJudgeDeps): EvaluationMovedJudgeService {
    return new EvaluationMovedJudgeService(deps);
  }

  private constructor(private readonly deps: EvaluationMovedJudgeDeps) {}

  /** The run's result: skipped or refused before any judge is chosen, or what its judge says. */
  async answer({
    run: given,
    runEvaluation,
  }: {
    run: RunEvaluationParams;
    runEvaluation: (run: RunEvaluationParams) => Promise<SingleEvaluationResult>;
  }): Promise<SingleEvaluationResult> {
    const writtenFor = await this.#findWrittenFor(given);
    const isAsWritten = writtenFor.length > 0;
    const run = isAsWritten ? runAsBeforeMove(given) : given;
    const [skipped] = await this.findSkips(run, { writtenFor });
    if (skipped) return skipped;
    const { projectId, evaluatorId, evaluatorVersion: version, settings, monitor } = run;
    const isNamed = Boolean(settings?.model) && !run.isDefaultModel;
    if (isNamed || !evaluatorId || !isLlmJudgeEvaluator(run.evaluatorType)) {
      return runEvaluation(run);
    }
    const choice = await this.deps.retired.projectModelOf(projectId);
    // An online run asks the project's normal model by itself.
    if (monitor && choice.kind === "normal") return runEvaluation(run);
    // A judge a member wrote runs as it is; one the upgrade wrote asks what its check asked.
    const lineage = { projectId, evaluatorId, version };
    const isMoved =
      isAsWritten || (await this.deps.evaluators.findRetiredTypes(lineage)).length > 0;
    if (!isMoved) return runEvaluation(run);
    if (choice.kind === "none") return NO_MODEL_TO_ASK;
    return runEvaluation({ ...run, settings: { ...settings, model: choice.model } });
  }

  /**
   * How a run without saved mappings reads its trace: a moved check goes on with the plain input,
   * where an LLM judge gets the whole trace.
   */
  async mappingDefaultsOf({
    mappings,
    variables,
    settings,
    ...run
  }: Omit<AskedQuestion, "settings"> & {
    settings: unknown;
    mappings: MappingState | null;
    variables?: Record<string, unknown> | undefined;
  }): Promise<{ readsWholeTrace?: false }> {
    if (variables || hasMappingEntries(mappings)) return {};
    if (typeof settings !== "object" || settings === null) return {};
    const asked = { ...run, settings: { ...settings } };
    return (await this.#findWrittenFor(asked)).length > 0 ? { readsWholeTrace: false } : {};
  }

  /** The retired type whose question the run asks, as the upgrade wrote it; none for any other. */
  async #findWrittenFor({
    projectId,
    evaluatorId,
    evaluatorVersion: version,
    evaluatorType,
    settings,
  }: AskedQuestion): Promise<string[]> {
    const question = judgeTextOf(settings);
    if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return [];
    if (!mayBeRetiredQuestion(question)) return [];
    return this.deps.evaluators.findRetiredTypes({ projectId, evaluatorId, version, question });
  }

  /** The skipped result of a run its judge has nothing to read for; none for one to be judged. */
  async findSkips(
    {
      projectId,
      evaluatorType,
      evaluatorId,
      evaluatorVersion,
      settings,
      data: input,
      traceMedia,
      trace,
      isGuardrail,
      guardrailDirection,
    }: RunEvaluationParams,
    /** The retired type its question was written for, where that was read already. */
    { writtenFor = [] }: { writtenFor?: readonly string[] } = {},
  ): Promise<SingleEvaluationResult[]> {
    if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return [];
    const reads = { prompt: judgeTextOf(settings), data: input.data, traceMedia };
    // The evaluator's history is read only for a run that lacks something.
    const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
    if (blank.length === 0 && !hasNoContent) return [];
    // With the editor off a guardrail and an online run judge what they are given, as they did.
    const mayJudgeBlank = guardsOrReadsTrace({ isGuardrail, guardrailDirection, trace });
    if (mayJudgeBlank && !(await this.deps.editorFlag?.isOn(projectId))) return [];
    const lineage = { projectId, evaluatorId, version: evaluatorVersion };
    const [retiredType] =
      writtenFor.length > 0 ? writtenFor : await this.deps.evaluators.findRetiredTypes(lineage);
    if (retiredType === undefined) return [];
    const [definition] = retiredEvaluatorDefinitions(retiredType);
    if (!definition) return [];
    const { requiredFields, name } = definition;
    const unmapped = input.type === "default" ? (input.unmapped ?? []) : [];
    const field = requiredFields.find((it) => blank.includes(it) && unmapped.includes(it));
    if (field) {
      const message = unmappedFieldMessageOf({ field, name });
      throw new EvaluatorConfigError(message, { meta: { evaluatorType: retiredType, field } });
    }
    const reading = movedJudgeReadingOf({ ...reads, retiredType, requiredFields });
    if (reading.kind === "missing") {
      const onTrace = trace !== undefined;
      throw new EvaluatorMissingFieldError(reading.field, name, { onTrace });
    }
    return reading.kind === "skipped" ? [reading.result] : [];
  }
}
