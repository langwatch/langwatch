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

import {
  fieldsNeededBy,
  unmappedFieldMessageOf,
} from "../../../rules/evaluation-empty-field.rules.ts";
import { sentFieldsOf } from "../../../rules/evaluation-llm-judge-call.rules.ts";
import {
  dataAsBeforeMove,
  movedJudgeReadingOf,
  NOTHING_BESIDE_ITS_QUESTION,
  unaskedResultsOf,
  unreadJudgeNamesOf,
} from "../../../rules/evaluation-moved-judge.rules.ts";
import { isApiGuardrailRun, NO_EARLIER_MESSAGES } from "../../../rules/guardrail-call.rules.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";
import {
  type EvaluationRetiredEvaluatorService,
  NO_MODEL_TO_ASK,
} from "./evaluation-retired-evaluator.service.ts";

export type EvaluationMovedJudgeDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findRetiredTypes">;
  retired: Pick<EvaluationRetiredEvaluatorService, "projectModelOf">;
  editorFlag?: { isOn(projectId: string): Promise<boolean> } | undefined;
  /** Read instead of the editor flag for a guardrail called over REST or an SDK (ADR-282). */
  guardrailBlockFlag?: { isOn(projectId: string): Promise<boolean> } | undefined;
}>;

/** What tells whether a run asks a question the upgrade wrote. */
export type AskedQuestion = Pick<
  RunEvaluationParams,
  "projectId" | "evaluatorId" | "evaluatorVersion" | "evaluatorType" | "settings"
>;

/** The retired type whose question the run asks, as the upgrade wrote it; none for any other. */
export async function findTypesWrittenFor({
  evaluators,
  asked: { projectId, evaluatorId, evaluatorVersion: version, evaluatorType, settings },
}: {
  evaluators: EvaluationMovedJudgeDeps["evaluators"];
  asked: AskedQuestion;
}): Promise<string[]> {
  const question = judgeTextOf(settings);
  if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return [];
  if (!mayBeRetiredQuestion(question)) return [];
  return evaluators.findRetiredTypes({ projectId, evaluatorId, version, question });
}

/** The run with what its check was sent before the upgrade moved it, and nothing beside it. */
function runAsBeforeMove(run: RunEvaluationParams): RunEvaluationParams {
  const data = dataAsBeforeMove({ prompt: judgeTextOf(run.settings), data: run.data });
  return { ...run, ...NOTHING_BESIDE_ITS_QUESTION, data };
}

/** Whether the run has no value for a field its question names, or its trace was read for. */
function lacksNamedField({ settings, data }: RunEvaluationParams): boolean {
  if (data.type !== "default") return false;
  const { data: read, unmapped = [], empty = [] } = data;
  if (unmapped.length > 0 || empty.length > 0) return true;
  return unreadJudgeNamesOf({ prompt: judgeTextOf(settings), data: read }).unread.length > 0;
}

/**
 * The outcome the retired type gave a run that lacks a field, by its old id and with the editor
 * off: a setup error, a refusal or a skipped result. None for a run its judge is asked.
 */
function oldTypeSkipsOf({
  run: { settings, data, trace, monitor, guardrailDirection },
  retiredType,
}: {
  run: RunEvaluationParams;
  retiredType: string;
}): SingleEvaluationResult[] {
  const [definition] = retiredEvaluatorDefinitions(retiredType);
  if (!definition || data.type !== "default") return [];
  const { requiredFields, name } = definition;
  const { unmapped = [], empty = [] } = data;
  const field = requiredFields.find((it) => unmapped.includes(it));
  if (field) throw unmappedFieldError({ field, name, retiredType });
  const needed = fieldsNeededBy(retiredType).find((it) => empty.includes(it));
  if (needed) throw new EvaluatorMissingFieldError(needed, name, { onTrace: true });
  // The API refuses a call that leaves a field out; a gateway asked the check without it.
  const isApiCall = !trace && !monitor && !guardrailDirection;
  const missing = requiredFields.find(
    (it) => data.data[it] === undefined || data.data[it] === null,
  );
  if (isApiCall && missing) throw new EvaluatorMissingFieldError(missing, name);
  return unaskedResultsOf({ prompt: judgeTextOf(settings), data: data.data });
}

/** Skips at the gateway, where the side of the call a guardrail is on never has the field. */
function skipsWithoutField({
  run: { trace, guardrailDirection },
  field,
  name,
}: {
  run: RunEvaluationParams;
  field: string;
  name: string;
}): SingleEvaluationResult[] {
  if (guardrailDirection === undefined) {
    throw new EvaluatorMissingFieldError(field, name, { onTrace: trace !== undefined });
  }
  const needed = field.replace(/_/g, " ");
  const details = `Skipped: ${name} needs the ${needed}, which this call does not have.`;
  return [{ status: "skipped", details }];
}

function unmappedFieldError({
  field,
  name,
  retiredType,
}: {
  field: string;
  name: string;
  retiredType: string;
}): EvaluatorConfigError {
  const message = unmappedFieldMessageOf({ field, name });
  return new EvaluatorConfigError(message, { meta: { evaluatorType: retiredType, field } });
}

/**
 * What the run's judge reads: a conversation sent to a guardrail is beside its fields. The text
 * that stands for an empty one is no conversation, so a check that needs one is skipped.
 */
function readsOf({ settings, data: input, traceMedia, ...run }: RunEvaluationParams) {
  const isBeside = isGuardrailRun(run) && input.type === "default";
  const data: Record<string, unknown> = isBeside
    ? { ...input.placeholders, ...sentFieldsOf(input.data) }
    : input.data;
  return {
    prompt: judgeTextOf(settings),
    data:
      isBeside && data.conversation === NO_EARLIER_MESSAGES ? { ...data, conversation: "" } : data,
    traceMedia,
    isNullText: input.type === "default" ? input.isNullText : undefined,
    isOnTrace: run.trace !== undefined,
  };
}

function isGuardrailRun({
  isGuardrail,
  guardrailDirection,
}: Pick<RunEvaluationParams, "isGuardrail" | "guardrailDirection">): boolean {
  return isGuardrail === true || guardrailDirection !== undefined;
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
    const [skipped] = (await this.#answersAsOldType({ run, isAsWritten }))
      ? writtenFor.flatMap((retiredType) => oldTypeSkipsOf({ run, retiredType }))
      : await this.findSkips(run, { writtenFor });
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

  /**
   * Whether a run that lacks a field ends as by the old id: every run with the editor off, and a
   * gateway's always, as a call carries only the request or the reply, whatever the check needs.
   */
  async #answersAsOldType({
    run,
    isAsWritten,
  }: {
    run: RunEvaluationParams;
    isAsWritten: boolean;
  }): Promise<boolean> {
    if (isApiGuardrailRun(run)) {
      return isAsWritten && lacksNamedField(run) && !(await this.#hasNewRules(run));
    }
    if (!isAsWritten || !lacksNamedField(run)) return false;
    if (run.guardrailDirection !== undefined) return true;
    return !(await this.deps.editorFlag?.isOn(run.projectId));
  }

  /** Whether a run that lacks a field is refused or skipped by its new rules (ADR-282). */
  async #hasNewRules(run: RunEvaluationParams): Promise<boolean> {
    const flag = isApiGuardrailRun(run) ? this.deps.guardrailBlockFlag : this.deps.editorFlag;
    return (await flag?.isOn(run.projectId)) ?? false;
  }

  #findWrittenFor(asked: AskedQuestion): Promise<string[]> {
    return findTypesWrittenFor({ evaluators: this.deps.evaluators, asked });
  }

  /** The skipped result of a run its judge has nothing to read for; none for one to be judged. */
  async findSkips(
    run: RunEvaluationParams,
    /** The retired type its question was written for, where that was read already. */
    { writtenFor = [] }: { writtenFor?: readonly string[] } = {},
  ): Promise<SingleEvaluationResult[]> {
    const { projectId, evaluatorType, evaluatorId, data: input, trace } = run;
    if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return [];
    const reads = readsOf(run);
    // The evaluator's history is read only for a run that lacks something.
    const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
    if (blank.length === 0 && !hasNoContent) return [];
    // With the editor off a guardrail and an online run judge what they are given, as they did.
    const isJudgedAsBefore = isGuardrailRun(run) || trace !== undefined;
    if (isJudgedAsBefore && !(await this.#hasNewRules(run))) return [];
    const lineage = { projectId, evaluatorId, version: run.evaluatorVersion };
    const [retiredType] =
      writtenFor.length > 0 ? writtenFor : await this.deps.evaluators.findRetiredTypes(lineage);
    if (retiredType === undefined) return [];
    const [definition] = retiredEvaluatorDefinitions(retiredType);
    if (!definition) return [];
    const { requiredFields, name } = definition;
    const unmapped = input.type === "default" ? (input.unmapped ?? []) : [];
    const field = requiredFields.find((it) => blank.includes(it) && unmapped.includes(it));
    if (field) throw unmappedFieldError({ field, name, retiredType });
    const reading = movedJudgeReadingOf({ ...reads, retiredType, requiredFields });
    if (reading.kind === "missing") return skipsWithoutField({ run, field: reading.field, name });
    return reading.kind === "skipped" ? [reading.result] : [];
  }
}
