import {
  AVAILABLE_EVALUATORS,
  codeEvaluatorConfigSchema,
  type CodeEvaluatorExecutionInput,
  evaluatorConfigSchema,
  evaluatorIdOrSlugInputSchema,
  evaluatorTypeSchema,
  getEvaluatorDefaultSettings,
  standardEvaluatorOutputFields,
  type Evaluator,
  type EvaluatorModelCount,
  type EvaluatorModelUse,
  type EvaluatorPromptConditions,
  type EvaluatorPromptConditionsQuery,
  type EvaluatorCreateInput,
  type EvaluatorField,
  type EvaluatorHistoryEntry,
  type EvaluatorIdOrSlugInput,
  type EvaluatorResultAugmentationInput,
  type EvaluatorUpdateInput,
  type EvaluatorWithFields,
  type ResolvedEvaluatorExecution,
  EvaluatorNotFoundError,
  EvaluatorInvalidTypeError,
  EvaluatorWorkflowAlreadyAssignedError,
  type EvaluatorCopy,
  type SingleEvaluationResult,
  type NativeEvaluatorExecutionInput,
  evaluatorWriteAuthorOf,
} from "@langwatch/evaluator-contract";
import { ValidationError } from "@langwatch/handled-error";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import {
  assertNotRetired,
  builtInEvaluatorWithFields,
  codeEvaluatorWithFields,
  isLlmJudgeRow,
  movedJudgeWithFields,
} from "../rules/evaluator-fields.rules.ts";
import { savedPromptCheckOf } from "../rules/evaluator-prompt.rules.ts";
import { readOf } from "../rules/evaluator-write-read.rules.ts";
import type { EvaluatorCodeExecution } from "./evaluator-code-execution.service.ts";
import {
  EvaluatorCopyService,
  type EvaluatorCopyPush,
  type EvaluatorCopySync,
  type EvaluatorCopyRef,
} from "./evaluator-copy.service.ts";
import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";
import { EvaluatorExecutionService } from "./evaluator-execution.service.ts";
import { EvaluatorFreshWriteService } from "./evaluator-fresh-write.service.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";
import type { EvaluatorHistoryService } from "./evaluator-history.service.ts";
import { EvaluatorRunService } from "./evaluator-run.service.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";
import { EvaluatorWorkflowVersionService } from "./evaluator-workflow-version.service.ts";

type EvaluatorServiceOptions = {
  repository: EvaluatorRepository;
  workflows: WorkflowApi;
  /** The trail one evaluator's change history is read off. */
  history: EvaluatorHistoryService;
  fallbackModels?: { defaultModel: string; embeddingsModel: string };
  codeExecution: EvaluatorCodeExecution;
  generateId: (kind: string) => string;
  /** Resolves `slug:label` addresses for execution. */
  versions: EvaluatorVersionService;
  /** The engine a save records; absent, saves record none and readers derive it. */
  engines?: Pick<EvaluatorEngineService, "forSave" | "forCopy">;
  /** Refuses a save that would stop a gateway guardrail. */
  guardrails: Pick<EvaluatorGuardrailCheckService, "assertKeepsRunning">;
};

/** A create as the process writes it: a copy names the evaluator whose engine it carries. */
export type EvaluatorServiceCreateInput = EvaluatorCreateInput & {
  /** The source of a copy; its engine is carried as it is, failing answers and asks included. */
  engineFrom?: Evaluator;
};

export class EvaluatorService {
  private readonly copies: EvaluatorCopyService;
  private readonly freshly = EvaluatorFreshWriteService.create();
  private readonly runs: EvaluatorRunService;
  private readonly execution: EvaluatorExecutionService;
  private readonly workflowVersions: EvaluatorWorkflowVersionService;

  static create(options: EvaluatorServiceOptions): EvaluatorService {
    return new EvaluatorService(options);
  }

  private constructor(private readonly options: EvaluatorServiceOptions) {
    this.runs = EvaluatorRunService.create(options);
    this.execution = EvaluatorExecutionService.create(options);
    this.workflowVersions = EvaluatorWorkflowVersionService.create(options);
    this.copies = EvaluatorCopyService.create(options);
  }

  executeNative(input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.runs.executeNative(input);
  }

  augmentResult(input: EvaluatorResultAugmentationInput): SingleEvaluationResult {
    return this.runs.augment(input);
  }

  executeCode(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.runs.executeCode(input);
  }

  async findById(input: { id: string; projectId: string }): Promise<Evaluator[]> {
    const evaluator = await this.options.repository.findById(input);

    return evaluator ? [evaluator] : [];
  }

  async getById(input: { id: string; projectId: string }): Promise<Evaluator> {
    const evaluator = await this.options.repository.findById(input);
    if (!evaluator) {
      throw new EvaluatorNotFoundError(input.id);
    }

    return evaluator;
  }

  async findByIdWithFields(input: {
    id: string;
    projectId: string;
  }): Promise<EvaluatorWithFields[]> {
    const evaluators = await this.findById(input);

    return Promise.all(evaluators.map((evaluator) => this.enrichWithFields({ evaluator })));
  }

  resolveForExecution(input: EvaluatorIdOrSlugInput): Promise<ResolvedEvaluatorExecution> {
    return this.execution.resolve(evaluatorIdOrSlugInputSchema.parse(input));
  }

  async findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator[]> {
    const evaluator = await this.options.repository.findBySlug(input);

    return evaluator ? [evaluator] : [];
  }

  async getBySlug(input: { slug: string; projectId: string }): Promise<Evaluator> {
    const evaluator = await this.options.repository.findBySlug(input);
    if (!evaluator) {
      throw new EvaluatorNotFoundError(input.slug);
    }

    return evaluator;
  }

  async findByWorkflow(input: { workflowId: string; projectId: string }): Promise<Evaluator[]> {
    const evaluator = await this.options.repository.findByWorkflow(input);

    return evaluator ? [evaluator] : [];
  }

  countByModel(input: { models: readonly string[] }): Promise<EvaluatorModelCount[]> {
    return this.options.repository.countByModel(input);
  }

  findModelUses(input: { models: readonly string[] }): Promise<EvaluatorModelUse[]> {
    return this.options.repository.findModelUses(input);
  }

  findPromptConditions(
    input: EvaluatorPromptConditionsQuery,
  ): Promise<EvaluatorPromptConditions[]> {
    return this.options.repository.findPromptConditions(input);
  }

  getAll(input: { projectId: string }): Promise<Evaluator[]> {
    return this.options.repository.findAll(input);
  }

  async getAllWithFields(input: { projectId: string }): Promise<EvaluatorWithFields[]> {
    const evaluators = await this.getAll(input);
    const judges = evaluators.filter(isLlmJudgeRow);
    const moved = new Set(
      await this.options.versions.findIdsMaybeMoved({ ...input, evaluators: judges }),
    );

    return Promise.all(
      evaluators.map((evaluator) =>
        moved.has(evaluator.id)
          ? this.enrichWithFields({ evaluator })
          : this.#withOwnFields(evaluator),
      ),
    );
  }

  async create(input: EvaluatorServiceCreateInput): Promise<Evaluator> {
    const parsed = evaluatorTypeSchema.safeParse(input.type);
    if (!parsed.success) {
      throw new EvaluatorInvalidTypeError(input.type);
    }

    const config = evaluatorConfigSchema.parse(input.config);

    if (parsed.data === "code") {
      codeEvaluatorConfigSchema.parse(config);
    }
    // A copy carries its source as it is, a check the upgrade has not moved yet included.
    if (parsed.data === "evaluator" && !input.engineFrom) {
      assertNotRetired(config);
      assertPromptConditionsClosed({ config });
    }

    if (input.workflowId) {
      await this.options.workflows.assertInProject({
        workflowId: input.workflowId,
        projectId: input.projectId,
      });
      const existing = await this.findByWorkflow({
        workflowId: input.workflowId,
        projectId: input.projectId,
      });
      if (existing.length > 0) {
        throw new EvaluatorWorkflowAlreadyAssignedError(input.workflowId);
      }
    }

    const { failOn, decisionAsks, examples, engineFrom, ...created } = input;
    const engine = engineFrom
      ? await this.options.engines?.forCopy({ projectId: input.projectId, source: engineFrom })
      : await this.options.engines?.forSave({
          evaluatorId: input.id,
          projectId: input.projectId,
          type: parsed.data,
          config,
          failOn,
          decisionAsks,
          examples,
        });
    return this.options.repository.create({
      ...created,
      type: parsed.data,
      config,
      ...engine,
      author: evaluatorWriteAuthorOf(input.caller),
    });
  }

  async createWithDefaults(input: EvaluatorCreateInput): Promise<Evaluator> {
    const config = evaluatorConfigSchema.parse(input.config);
    const evaluatorType =
      typeof config.evaluatorType === "string" ? config.evaluatorType : undefined;
    const definition = evaluatorType
      ? AVAILABLE_EVALUATORS[evaluatorType as keyof typeof AVAILABLE_EVALUATORS]
      : undefined;
    if (definition && input.type === "evaluator") {
      config.settings = {
        ...getEvaluatorDefaultSettings(definition, input.resolved, this.options.fallbackModels),
        ...(config.settings && typeof config.settings === "object" ? config.settings : {}),
      };
    }

    return this.create({ ...input, config });
  }

  update(input: EvaluatorUpdateInput): Promise<Evaluator> {
    return this.options.repository.holdGuardrails({
      evaluators: [input],
      write: () => this.freshly.run(() => this.#updateOnce(input)),
    });
  }

  /** Refuses what {@link update} would refuse, and writes nothing. */
  async checkUpdate(input: EvaluatorUpdateInput): Promise<void> {
    await this.#preparedUpdate(input);
  }

  async #updateOnce(input: EvaluatorUpdateInput): Promise<Evaluator> {
    return this.options.repository.update(await this.#preparedUpdate(input));
  }

  async #preparedUpdate(
    input: EvaluatorUpdateInput,
  ): Promise<Parameters<EvaluatorRepository["update"]>[0]> {
    const existing = await this.getById({
      id: input.id,
      projectId: input.projectId,
    });
    if (input.data.type !== undefined) {
      evaluatorTypeSchema.parse(input.data.type);
    }

    if (input.data.config !== undefined) {
      const config = evaluatorConfigSchema.parse(input.data.config);
      if ((input.data.type ?? existing.type) === "code") {
        codeEvaluatorConfigSchema.parse(config);
      }
      assertPromptConditionsClosed({ config, stored: existing });
    }

    if (input.data.workflowId) {
      await this.options.workflows.assertInProject({
        workflowId: input.data.workflowId,
        projectId: input.projectId,
      });
    }
    const pin = this.workflowVersions.pinOnUpdate({ existing, data: input.data });

    const { failOn, decisionAsks, examples } = input;
    const { type, config, workflowId } = input.data;
    const isJudged = [type, config, failOn, decisionAsks, examples].some(
      (field) => field !== undefined,
    );
    const engine = isJudged
      ? await this.options.engines?.forSave({
          evaluatorId: input.id,
          projectId: input.projectId,
          type: type ?? existing.type,
          config: config ?? existing.config,
          stored: existing.engine ?? null,
          failOn,
          decisionAsks,
          examples,
        })
      : undefined;
    await this.options.guardrails.assertKeepsRunning({
      before: existing,
      after: {
        ...existing,
        type: type ?? existing.type,
        config: config ?? existing.config,
        workflowId: workflowId === undefined ? existing.workflowId : workflowId,
        ...(pin.kind === "write" ? { workflowVersionId: pin.workflowVersionId } : {}),
        engine: engine?.engine ?? null,
      },
    });
    return {
      id: input.id,
      projectId: input.projectId,
      data: input.data,
      commitMessage: input.commitMessage,
      author: evaluatorWriteAuthorOf(input.caller),
      ...(pin.kind === "write" ? { workflowVersionId: pin.workflowVersionId } : {}),
      ...engine,
      ...(engine?.engine === undefined ? {} : { onRead: readOf(existing) }),
    };
  }

  async archive(input: { id: string; projectId: string }): Promise<Evaluator> {
    await this.getById(input);

    return this.options.repository.archive(input);
  }

  /** The evaluator with its fields; a judge the upgrade wrote keeps those it was required. */
  async enrichWithFields({
    evaluator,
    version = null,
  }: {
    evaluator: Evaluator;
    /** The version the evaluator was read at; null for the latest. */
    version?: number | null | undefined;
  }): Promise<EvaluatorWithFields> {
    const own = await this.#withOwnFields(evaluator);
    if (!isLlmJudgeRow(evaluator)) return own;
    const { id: evaluatorId, projectId } = evaluator;
    const lineage = { projectId, evaluatorId, version };
    const [retiredType] = await this.options.versions.findRetiredTypes(lineage);
    return retiredType === undefined ? own : movedJudgeWithFields({ evaluator: own, retiredType });
  }

  async #withOwnFields(evaluator: Evaluator): Promise<EvaluatorWithFields> {
    if (evaluator.type === "workflow" && evaluator.workflowId) {
      const workflow = await this.workflowVersions.fieldsAt({
        workflowId: evaluator.workflowId,
        projectId: evaluator.projectId,
        versionId: evaluator.workflowVersionId ?? null,
      });

      return {
        ...evaluator,
        fields: workflow.fields,
        outputFields: workflow.outputFields.length
          ? workflow.outputFields
          : [...standardEvaluatorOutputFields],
        ...(workflow.workflowName ? { workflowName: workflow.workflowName } : {}),
        ...(workflow.workflowIcon ? { workflowIcon: workflow.workflowIcon } : {}),
        ...(workflow.version ? { workflowVersion: workflow.version } : {}),
        publishedWorkflowVersion: workflow.published ?? null,
      };
    }

    if (evaluator.type === "code") return codeEvaluatorWithFields(evaluator);

    return builtInEvaluatorWithFields(evaluator);
  }

  async getWorkflowFields(input: { id: string; projectId: string }): Promise<{
    evaluatorId: string;
    evaluatorType: string;
    workflowId?: string;
    workflowName?: string;
    workflowIcon?: string;
    fields: EvaluatorField[];
    outputFields: EvaluatorField[];
  }> {
    const evaluator = await this.getById(input);
    if (evaluator.type !== "workflow" || !evaluator.workflowId) {
      return {
        evaluatorId: evaluator.id,
        evaluatorType: evaluator.type,
        fields: [],
        outputFields: [...standardEvaluatorOutputFields],
      };
    }

    const workflow = await this.workflowVersions.fieldsAt({
      workflowId: evaluator.workflowId,
      projectId: input.projectId,
      versionId: evaluator.workflowVersionId ?? null,
    });

    return {
      evaluatorId: evaluator.id,
      evaluatorType: evaluator.type,
      workflowId: evaluator.workflowId,
      ...(workflow.workflowName ? { workflowName: workflow.workflowName } : {}),
      ...(workflow.workflowIcon ? { workflowIcon: workflow.workflowIcon } : {}),
      fields: workflow.fields,
      outputFields: workflow.outputFields.length
        ? workflow.outputFields
        : [...standardEvaluatorOutputFields],
    };
  }

  getCopies(input: EvaluatorCopyRef): Promise<EvaluatorCopy[]> {
    return this.copies.getCopies(input);
  }

  pushToCopies(input: EvaluatorCopyPush): Promise<{ pushedTo: number; selectedCopies: number }> {
    return this.copies.pushToCopies(input);
  }

  syncFromSource(input: EvaluatorCopySync): Promise<{ ok: true }> {
    return this.copies.syncFromSource(input);
  }

  getCopySource(input: EvaluatorCopyRef): Promise<{ copy: Evaluator; source: Evaluator }> {
    return this.copies.getCopySource(input);
  }

  getHistory(input: { evaluatorId: string; projectId: string }): Promise<EvaluatorHistoryEntry[]> {
    return this.options.history.listForEvaluator(input);
  }
}

/** Refuses a save whose prompt opens a condition and never closes it. */
function assertPromptConditionsClosed(save: Parameters<typeof savedPromptCheckOf>[0]): void {
  const check = savedPromptCheckOf(save);
  if (check.kind === "closed") return;
  const { message } = check;
  throw new ValidationError(message, { meta: { fieldErrors: { prompt: [message] } } });
}
