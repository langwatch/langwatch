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
  retiredEvaluatorTypes,
  type RetiredEvaluatorJudge,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import {
  type DefaultJudgeModel,
  defaultJudgeModelOf,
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
import type { EvaluationProjectChatModelsService } from "./evaluation-project-chat-models.service.ts";

/** The feature whose model is the project's normal evaluator model. */
const PROJECT_JUDGE_FEATURE_KEY = "evaluator.create_default";

export type EvaluationRetiredEvaluatorDeps = Readonly<{
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  /** The project's normal evaluator model. */
  projectModels: Pick<EvaluationModelCascadeService, "findModelToCall">;
  /**
   * Whether the project has the new editor, and which models it can call. A process without it
   * runs no LLM judge: it reads the editor as off and names the project's normal model.
   */
  llmJudge?:
    | (Pick<EvaluationLlmJudgeService, "isOn" | "isLangevalsAzure"> &
        Readonly<{ chatModelsOf(input: { projectId: string }): ProjectChatModels }>)
    | undefined;
  /** Which keys a check that called Azure Content Safety or OpenAI's moderation API has. */
  modelEnvResolver: Pick<EvaluatorModelEnvService, "resolveForEvaluator">;
  /**
   * The hosted product, where LangWatch Instant answers with the new editor on and no decision
   * model of the project's own, and where moderation never had a key.
   */
  isSaas: boolean;
}>;

/** The project's chat models, its providers read once for the choice they are for. */
type ProjectChatModels = Pick<EvaluationProjectChatModelsService, "canCall" | "findOwn">;

/** What says whether langevals answers a check, on which model. */
type LangevalsRunCheck = Omit<LangevalsAzureCheck, "engine"> &
  Readonly<{
    projectId: string;
    settings?: Record<string, unknown> | null | undefined;
    monitor?: Readonly<{ engine?: EvaluatorEngine | null | undefined }> | undefined;
  }>;

/** The judge of a run; without a model it names none, and its reading is the error saying so. */
type RetiredRunJudge = RetiredEvaluatorJudge & Readonly<{ hasModel: boolean }>;

/** A check as it was saved, with the model it named, if any, and what its choice reads. */
type SavedCheck = Readonly<{
  projectId: string;
  settings?: Record<string, unknown> | null | undefined;
  /** None where the process runs no LLM judge. */
  chatModels: ProjectChatModels | undefined;
}>;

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
    chatModels,
    runEvaluator,
  }: {
    run: RunEvaluationParams;
    /** Those the run was already looked up in, so that its providers are not read again. */
    chatModels: ProjectChatModels | undefined;
    runEvaluator: (run: RunEvaluationParams) => Promise<SingleEvaluationResult>;
  }): Promise<SingleEvaluationResult> {
    const [skipped] = await this.findSkips(run);
    if (skipped) return skipped;
    const [judge] = await this.retiredJudgesOf({ ...run, chatModels });
    if (!judge) return runEvaluator(run);
    const { evaluatorType, settings, engine } = judge;
    const reading = this.readingOf({ judge, data: run.data.data });
    if (reading.kind === "unasked") return reading.result;
    // Its question names all it reads, so the agent's own instructions are not sent beside it.
    const context = { systemInstructions: "", variables: undefined };
    const monitor = run.monitor && { ...run.monitor, engine };
    const data = { ...run.data, data: reading.data };
    const isModelChecked = this.deps.llmJudge !== undefined;
    const asked = { ...run, ...context, evaluatorType, settings, monitor, data, isModelChecked };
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

  /** The retired checks whose service was never set up for the project, by type. */
  async findTypesNotSetUp({ projectId }: { projectId: string }): Promise<string[]> {
    const types = await Promise.all(
      retiredEvaluatorTypes().map(async (evaluatorType) => {
        const skips = await this.findSkips({ projectId, evaluatorType });
        return skips.length > 0 ? [evaluatorType] : [];
      }),
    );
    return types.flat();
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
  async langevalsRunsOf<Check extends LangevalsRunCheck>(
    check: Check,
    { chatModels }: Pick<SavedCheck, "chatModels"> = this.chatModelsOf(check.projectId),
  ): Promise<Check[]> {
    const { llmJudge } = this.deps;
    const named = await this.#onProjectModel(check);
    const { evaluatorType, settings, monitor } = named;
    const isAzure = await llmJudge?.isLangevalsAzure({ ...named, engine: monitor?.engine });
    if (!isAzure) return [];
    if (!isRetiredEvaluatorType(evaluatorType)) return [named];
    return (await chatModels?.canCall(String(settings?.model))) ? [named] : [];
  }

  /** The project's chat models for one choice, however many of its models are asked about. */
  chatModelsOf(projectId: string): Pick<SavedCheck, "chatModels"> {
    return { chatModels: this.deps.llmJudge?.chatModelsOf({ projectId }) };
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
    const lookup = this.chatModelsOf(input.projectId);
    if ((await this.langevalsRunsOf(input, lookup)).length > 0) return [];
    const asked = ragasJudgesOf(input);
    return asked.length > 0 ? asked : this.retiredJudgesOf({ ...input, ...lookup });
  }

  /** The judge a retired evaluator's id means, on the model that can answer for the project. */
  async retiredJudgesOf({
    projectId,
    evaluatorType,
    settings,
    chatModels = this.chatModelsOf(projectId).chatModels,
  }: Omit<SavedCheck, "chatModels"> &
    Partial<Pick<SavedCheck, "chatModels">> & { evaluatorType: string }): Promise<
    RetiredRunJudge[]
  > {
    const read = readRetiredEvaluator({ evaluatorType, settings });
    if (read.kind === "current") return [];
    const chosen = await this.#decisionChoiceOf(projectId);
    if (chosen.kind === "decision") return [{ ...read.judgeOn(chosen), hasModel: true }];
    const [model] = await this.#findProjectModels({ projectId, settings, chatModels });
    if (!model) return [{ ...read.judgeOn({ model: "", kind: "llm_judge" }), hasModel: false }];
    return [{ ...read.judgeOn({ model, kind: "llm_judge" }), hasModel: true }];
  }

  /**
   * The chat model that judges where no decision model does: the saved one, else the project's
   * normal one, else a small one of a provider the project switched on with its own key. The first
   * the project can call, or none (ADR-286 decision 5).
   */
  async #findProjectModels({ projectId, settings, chatModels }: SavedCheck): Promise<string[]> {
    const saved = settings?.model;
    if (typeof saved === "string" && (await chatModels?.canCall(saved))) return [saved];
    const featureKey = PROJECT_JUDGE_FEATURE_KEY;
    const normal = await this.deps.projectModels.findModelToCall({ projectId, featureKey });
    if (!chatModels) return normal ? [normal] : [];
    if (normal && (await chatModels.canCall(normal))) return [normal];
    for (const model of await chatModels.findOwn()) {
      if (await chatModels.canCall(model)) return [model];
    }
    return [];
  }

  /** On the hosted product, a check runs on the project's own models until its editor is on. */
  async #runsOnProjectModels(projectId: string): Promise<boolean> {
    const { isSaas, llmJudge } = this.deps;
    return isSaas && !(await llmJudge?.isOn({ projectId }));
  }

  /** The decision model that judges, LangWatch Instant only once the editor is on, or none. */
  async #decisionChoiceOf(projectId: string): Promise<DefaultJudgeModel> {
    const { isSaas, decisionModels } = this.deps;
    const column = await decisionModels.resolveDecisionModel({ projectId });
    if (await this.#runsOnProjectModels(projectId)) {
      const isOwn = column.kind === "own";
      return isOwn ? { kind: "decision", model: column.model } : { kind: "project_model" };
    }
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
