/**
 * A run that names a retired evaluator (ADR-286) or a RAGAS check, as the judge its id and
 * settings mean: for a retired one, the same judge the upgrade writes for a saved one.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { AZURE_SAFETY_NOT_CONFIGURED_MESSAGE } from "@langwatch/evaluation-contract";
import {
  type EvaluatorEngine,
  isLlmJudgeEvaluator,
  isRetiredEvaluatorType,
  promptVariablesOf,
  type RagasJudge,
  ragasJudgesOf,
  readRetiredEvaluator,
  retiredEvaluatorDefinitions,
  type RetiredEvaluatorJudge,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  type DefaultJudgeModel,
  defaultJudgeModelOf,
  isDecisionModelId,
  isShutDownModel,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import { OPENAI_MODERATION_NOT_SET_UP } from "../../../rules/evaluation-guardrail.rules.ts";
import type { LangevalsAzureCheck } from "../../../rules/evaluation-langevals-azure.rules.ts";
import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import {
  NO_CONVERSATION,
  NO_LANGUAGE_TO_COMPARE_WITH,
} from "../../../rules/evaluation-moved-judge.rules.ts";
import { hasPromptValue } from "../../../rules/judge-prompt-conditions.rules.ts";
import type { EvaluatorModelEnvService } from "../../evaluators/services/evaluator-model-env.service.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";
import type { EvaluationLlmJudgeService } from "./evaluation-llm-judge.service.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";

/** The feature whose model is the project's normal evaluator model. */
const PROJECT_JUDGE_FEATURE_KEY = "evaluator.create_default";

export type EvaluationRetiredEvaluatorDeps = Readonly<{
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  /** The project's normal evaluator model, asked where no decision model can answer. */
  projectModels: Pick<EvaluationModelCascadeService, "findModelToCall">;
  /**
   * Whether the project has the new editor, and whether it can call the model a check was saved
   * with. A process without it reads the editor as off.
   */
  llmJudge?:
    | Pick<EvaluationLlmJudgeService, "isOn" | "assertModelEnabled" | "isLangevalsAzure">
    | undefined;
  /** Which keys a check that called Azure Content Safety or OpenAI's moderation API has. */
  modelEnvResolver: Pick<EvaluatorModelEnvService, "resolveForEvaluator">;
  /**
   * The hosted product, where LangWatch Instant answers with the new editor on and no decision
   * model of the project's own, and where moderation never had a key.
   */
  isSaas: boolean;
}>;

/** What says whether langevals answers a check, on which model. */
type LangevalsRunCheck = Omit<LangevalsAzureCheck, "engine"> &
  Readonly<{
    projectId: string;
    settings?: Record<string, unknown> | null | undefined;
    monitor?: Readonly<{ engine?: EvaluatorEngine | null | undefined }> | undefined;
  }>;

/** The judge of a run; without a model it names none, and its reading is the error saying so. */
type RetiredRunJudge = RetiredEvaluatorJudge & Readonly<{ hasModel: boolean }>;

/** The model a run's judge names, or the project's normal evaluator model. */
type JudgeModelChoice = DefaultJudgeModel | Readonly<{ kind: "llm_judge"; model: string }>;

const NO_EXPECTED_OUTPUT = "Skipped: there is no expected output to compare the output with.";
const NO_MODEL_TO_ASK: SingleEvaluationResult = {
  status: "error",
  error_type: "model_not_configured",
  details:
    "This check asks a model, and the project has none it can use. Add a model provider and set a default model in Settings > Model Providers.",
  traceback: [],
};

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

export class EvaluationRetiredEvaluatorService {
  static create(deps: EvaluationRetiredEvaluatorDeps): EvaluationRetiredEvaluatorService {
    return new EvaluationRetiredEvaluatorService(deps);
  }

  private constructor(private readonly deps: EvaluationRetiredEvaluatorDeps) {}

  /** The run's result: a retired id's from the judge it means, any other from its own evaluator. */
  async answer({
    run,
    runEvaluator,
  }: {
    run: RunEvaluationParams;
    runEvaluator: (run: RunEvaluationParams) => Promise<SingleEvaluationResult>;
  }): Promise<SingleEvaluationResult> {
    const [skipped] = await this.findSkips(run);
    if (skipped) return skipped;
    const [judge] = await this.retiredJudgesOf(run);
    if (!judge) return runEvaluator(run);
    const { evaluatorType, settings, engine } = judge;
    const reading = this.readingOf({ judge, data: run.data.data });
    if (reading.kind === "unasked") return reading.result;
    // Its question names all it reads, so the agent's own instructions are not sent beside it.
    const context = { systemInstructions: "", variables: undefined };
    const monitor = run.monitor && { ...run.monitor, engine };
    const data = { ...run.data, data: reading.data };
    const asked = { ...run, ...context, evaluatorType, settings, monitor, data };
    return this.resultOf({ judge, result: await runEvaluator(asked) });
  }

  /**
   * The skipped result of a check whose service was never set up: it judged nothing there, so its
   * judge does not start to (ADR-288). None for any other run.
   */
  async findSkips({
    projectId,
    evaluatorType,
  }: {
    projectId: string;
    evaluatorType: string;
  }): Promise<SingleEvaluationResult[]> {
    const read = readRetiredEvaluator({ evaluatorType, settings: undefined });
    if (read.kind === "current" || !read.neededService) return [];
    if (await this.#isSetUp({ projectId, evaluatorType })) return [];
    const details =
      read.neededService === "azure_safety"
        ? AZURE_SAFETY_NOT_CONFIGURED_MESSAGE
        : OPENAI_MODERATION_NOT_SET_UP;
    return [{ status: "skipped", details }];
  }

  /** Whether every variable the evaluator sent its service is set. */
  async #isSetUp({
    projectId,
    evaluatorType,
  }: {
    projectId: string;
    evaluatorType: string;
  }): Promise<boolean> {
    if (this.deps.isSaas && evaluatorType === "openai/moderation") return false;
    const [evaluator] = retiredEvaluatorDefinitions(evaluatorType);
    if (!evaluator) return true;
    const { env } = await this.deps.modelEnvResolver.resolveForEvaluator({
      projectId,
      evaluatorType,
      evaluator,
    });
    return evaluator.envVars.every((name) => Boolean(env[name]));
  }

  /**
   * The check as langevals answers it on Azure (ADR-292): one, or none. A retired check whose saved
   * model the project cannot call is none, as its judge runs on the project's own.
   */
  async langevalsRunsOf<Check extends LangevalsRunCheck>(check: Check): Promise<Check[]> {
    const { llmJudge } = this.deps;
    const named = await this.#onProjectModel(check);
    const { projectId, evaluatorType, settings, monitor } = named;
    const isAzure = await llmJudge?.isLangevalsAzure({ ...named, engine: monitor?.engine });
    if (!isAzure) return [];
    if (!isRetiredEvaluatorType(evaluatorType)) return [named];
    return (await this.#canCall({ projectId, model: String(settings?.model) })) ? [named] : [];
  }

  /** An online LLM judge or a RAGAS check saved without a model, on the model its judge asks. */
  async #onProjectModel<Check extends LangevalsRunCheck>(check: Check): Promise<Check> {
    const { projectId, evaluatorType, settings, monitor } = check;
    const isOnlineJudge = monitor !== undefined && isLlmJudgeEvaluator(evaluatorType);
    const asksProject = isOnlineJudge || ragasJudgesOf({ evaluatorType, settings }).length > 0;
    if (settings?.model || !asksProject) return check;
    const featureKey = PROJECT_JUDGE_FEATURE_KEY;
    const model = await this.deps.projectModels.findModelToCall({ projectId, featureKey });
    return model ? { ...check, settings: { ...settings, model } } : check;
  }

  /** The judge a run is answered by; none for one that still answers itself, as on Azure. */
  async judgesOf(input: {
    projectId: string;
    evaluatorType: string;
    settings: Record<string, unknown> | null | undefined;
  }): Promise<(RetiredRunJudge | RagasJudge)[]> {
    if ((await this.langevalsRunsOf(input)).length > 0) return [];
    const asked = ragasJudgesOf(input);
    return asked.length > 0 ? asked : this.retiredJudgesOf(input);
  }

  /** The judge a retired evaluator's id means, on the model that can answer for the project. */
  async retiredJudgesOf({
    projectId,
    evaluatorType,
    settings,
  }: {
    projectId: string;
    evaluatorType: string;
    settings?: Record<string, unknown> | null | undefined;
  }): Promise<RetiredRunJudge[]> {
    const read = readRetiredEvaluator({ evaluatorType, settings });
    if (read.kind === "current") return [];
    const chosen = (await this.#runsOnProjectModels(projectId))
      ? await this.#projectChoiceOf({ projectId, settings })
      : await this.#defaultChoiceOf(projectId);
    if (chosen.kind !== "project_model") return [{ ...read.judgeOn(chosen), hasModel: true }];
    const model = await this.deps.projectModels.findModelToCall({
      projectId,
      featureKey: PROJECT_JUDGE_FEATURE_KEY,
    });
    if (!model) return [{ ...read.judgeOn({ model: "", kind: "llm_judge" }), hasModel: false }];
    return [{ ...read.judgeOn({ model, kind: "llm_judge" }), hasModel: true }];
  }

  /** On the hosted product, a check runs on the project's own models until its editor is on. */
  async #runsOnProjectModels(projectId: string): Promise<boolean> {
    const { isSaas, llmJudge } = this.deps;
    return isSaas && !(await llmJudge?.isOn({ projectId }));
  }

  /** The project's ready decision model, else the saved one it can call, else its normal one. */
  async #projectChoiceOf({
    projectId,
    settings,
  }: {
    projectId: string;
    settings: Record<string, unknown> | null | undefined;
  }): Promise<JudgeModelChoice> {
    const column = await this.deps.decisionModels.resolveDecisionModel({ projectId });
    if (column.kind === "own") return { kind: "decision", model: column.model };
    const model = settings?.model;
    if (typeof model !== "string" || !(await this.#canCall({ projectId, model }))) {
      return { kind: "project_model" };
    }
    return { kind: "llm_judge", model };
  }

  /** Whether a chat model still answers and one of the project's providers serves it. */
  async #canCall({ projectId, model }: { projectId: string; model: string }): Promise<boolean> {
    const { llmJudge } = this.deps;
    if (!llmJudge || !model || isDecisionModelId(model) || isShutDownModel(model)) return false;
    try {
      await llmJudge.assertModelEnabled({ projectId, settings: { model } });
      return true;
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "evaluator_config_error") return false;
      throw error;
    }
  }

  async #defaultChoiceOf(projectId: string): Promise<JudgeModelChoice> {
    const { isSaas, decisionModels } = this.deps;
    const column = await decisionModels.resolveDecisionModel({ projectId });
    const available = isSaas
      ? []
      : await decisionModels.listDecisionModelsForProject({ projectId });
    return defaultJudgeModelOf({ isSaas, column, available });
  }

  /**
   * What the judge reads of a call: the fields its question names. Without a conversation, or an
   * input or expected output to compare with, nothing is asked. With no model, the result says so.
   */
  private readingOf({
    judge,
    data,
  }: {
    judge: RetiredRunJudge;
    data: Record<string, unknown>;
  }):
    | { kind: "asked"; data: Record<string, unknown> }
    | { kind: "unasked"; result: SingleEvaluationResult } {
    const named = new Set(promptVariablesOf(judge.settings.prompt));
    const read = Object.fromEntries(Object.entries(data).filter(([field]) => named.has(field)));
    if (judge.settings.prompt === RIGHT_LANGUAGE_PROMPT && isBlank(read.input)) {
      return {
        kind: "unasked",
        result: { status: "skipped", details: NO_LANGUAGE_TO_COMPARE_WITH },
      };
    }
    if (judge.settings.prompt === SAME_MEANING_PROMPT && isBlank(read.expected_output)) {
      return { kind: "unasked", result: { status: "skipped", details: NO_EXPECTED_OUTPUT } };
    }
    if (named.has("conversation") && !hasPromptValue({ name: "conversation", data: read })) {
      return { kind: "unasked", result: { status: "skipped", details: NO_CONVERSATION } };
    }
    if (!judge.hasModel) return { kind: "unasked", result: NO_MODEL_TO_ASK };
    return { kind: "asked", data: read };
  }

  /** The judge's result with its failing answers applied, saying what ran. */
  private resultOf({
    judge,
    result,
  }: {
    judge: RetiredEvaluatorJudge;
    result: SingleEvaluationResult;
  }): SingleEvaluationResult {
    const applied = failOnApplied({ engine: judge.engine, result });
    if (applied.status !== "processed") return applied;
    const ran = `Ran as ${judge.evaluatorType} on ${judge.settings.model}.`;
    return { ...applied, details: applied.details ? `${ran} ${applied.details}` : ran };
  }
}
