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
  EvaluatorCopySelectionError,
  EvaluatorInvalidTypeError,
  EvaluatorIsNotCopyError,
  EvaluatorSourceNotFoundError,
  EvaluatorWorkflowAlreadyAssignedError,
  type EvaluatorCopy,
  type SingleEvaluationResult,
  type NativeEvaluatorExecutionInput,
  evaluatorWriteAuthorOf,
} from "@langwatch/evaluator-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import {
  assertNotRetired,
  builtInEvaluatorWithFields,
  codeEvaluatorWithFields,
} from "../rules/evaluator-fields.rules.ts";
import type { EvaluatorCodeExecution } from "./evaluator-code-execution.service.ts";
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

type CopyWrite = {
  copy: Pick<Evaluator, "id" | "projectId">;
  source: Evaluator;
  commitMessage: string;
};

/** What a write that keeps part of the stored engine was made from, for the store to check. */
function readOf({ config, engine }: Evaluator): Pick<Evaluator, "config" | "engine"> {
  return { config, engine: engine ?? null };
}

export class EvaluatorService {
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

    return Promise.all(evaluators.map((evaluator) => this.enrichWithFields(evaluator)));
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

    return Promise.all(evaluators.map((evaluator) => this.enrichWithFields(evaluator)));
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
    if (parsed.data === "evaluator" && !input.engineFrom) assertNotRetired(config);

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

    const { failOn, decisionAsks, engineFrom, ...created } = input;
    const engine = engineFrom
      ? await this.options.engines?.forCopy({ projectId: input.projectId, source: engineFrom })
      : await this.options.engines?.forSave({
          projectId: input.projectId,
          type: parsed.data,
          config,
          ...(failOn === undefined ? {} : { failOn }),
          ...(decisionAsks === undefined ? {} : { decisionAsks }),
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
    return this.freshly.run(() => this.#updateOnce(input));
  }

  async #updateOnce(input: EvaluatorUpdateInput): Promise<Evaluator> {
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
    }

    if (input.data.workflowId) {
      await this.options.workflows.assertInProject({
        workflowId: input.data.workflowId,
        projectId: input.projectId,
      });
    }
    const pin = this.workflowVersions.pinOnUpdate({ existing, data: input.data });

    const { failOn, decisionAsks } = input;
    const engine =
      input.data.config !== undefined ||
      input.data.type !== undefined ||
      failOn !== undefined ||
      decisionAsks !== undefined
        ? await this.options.engines?.forSave({
            projectId: input.projectId,
            type: input.data.type ?? existing.type,
            config: input.data.config ?? existing.config,
            stored: existing.engine ?? null,
            ...(failOn === undefined ? {} : { failOn }),
            ...(decisionAsks === undefined ? {} : { decisionAsks }),
          })
        : undefined;
    if (input.data.config !== undefined || input.data.type !== undefined) {
      await this.options.guardrails.assertKeepsRunning({
        before: existing,
        after: {
          ...existing,
          type: input.data.type ?? existing.type,
          config: input.data.config ?? existing.config,
          workflowId: input.data.workflowId ?? existing.workflowId,
          engine: engine?.engine ?? null,
        },
      });
    }
    return this.options.repository.update({
      id: input.id,
      projectId: input.projectId,
      data: input.data,
      commitMessage: input.commitMessage,
      author: evaluatorWriteAuthorOf(input.caller),
      ...(pin.kind === "write" ? { workflowVersionId: pin.workflowVersionId } : {}),
      ...engine,
      ...(engine?.engine === undefined ? {} : { onRead: readOf(existing) }),
    });
  }

  async archive(input: { id: string; projectId: string }): Promise<Evaluator> {
    await this.getById(input);

    return this.options.repository.archive(input);
  }

  async enrichWithFields(evaluator: Evaluator): Promise<EvaluatorWithFields> {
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

  async getCopies(input: { evaluatorId: string; projectId: string }): Promise<EvaluatorCopy[]> {
    await this.getById({ id: input.evaluatorId, projectId: input.projectId });

    return this.options.repository.findCopies({ evaluatorId: input.evaluatorId });
  }

  async pushToCopies(input: {
    projectId: string;
    evaluatorId: string;
    copyIds?: string[];
    allowedProjectIds?: string[];
  }): Promise<{ pushedTo: number; selectedCopies: number }> {
    const source = await this.getById({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    const copies = await this.options.repository.findCopies({
      evaluatorId: input.evaluatorId,
    });
    const selected = input.copyIds
      ? copies.filter((copy) => input.copyIds?.includes(copy.id))
      : copies;
    if (!selected.length) {
      throw new EvaluatorCopySelectionError(input.evaluatorId);
    }

    const allowed = input.allowedProjectIds ? new Set(input.allowedProjectIds) : undefined;
    const writable = allowed ? selected.filter((copy) => allowed.has(copy.projectId)) : selected;
    // Asked of every copy before one is written, so a refusal leaves them all as they were.
    await Promise.all(writable.map((copy) => this.#assertCopyKeepsGuardrails({ copy, source })));
    await Promise.all(
      writable.map((copy) =>
        this.#writeFromSource({
          copy,
          source,
          commitMessage: "Pushed from the source evaluator",
        }),
      ),
    );

    return { pushedTo: writable.length, selectedCopies: selected.length };
  }

  async syncFromSource(input: { projectId: string; evaluatorId: string }): Promise<{ ok: true }> {
    const copy = await this.getById({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    const { source } = await this.getCopySource({
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
    });
    await this.#assertCopyKeepsGuardrails({ copy, source });
    await this.#writeFromSource({
      copy,
      source,
      commitMessage: "Synced from the source evaluator",
    });

    return { ok: true };
  }

  async #assertCopyKeepsGuardrails({
    copy: { id, projectId },
    source: { type, config },
  }: Pick<CopyWrite, "copy" | "source">): Promise<void> {
    const before = await this.getById({ id, projectId });
    await this.options.guardrails.assertKeepsRunning({
      before,
      after: { ...before, type, config, engine: null },
    });
  }

  /** Writes the source's name, type, config and engine onto one copy, as a push or a sync does. */
  #writeFromSource(input: CopyWrite): Promise<void> {
    return this.freshly.run(() => this.#writeFromSourceOnce(input));
  }

  async #writeFromSourceOnce({ copy, source, commitMessage }: CopyWrite): Promise<void> {
    const config = evaluatorConfigSchema.safeParse(source.config);
    const { id, projectId } = copy;
    const read = await this.options.repository.findById({ id, projectId });
    const stored = read?.engine;
    const engine = await this.options.engines?.forCopy({ projectId, source, stored });
    await this.options.repository.updateNameAndConfig({
      id,
      projectId,
      name: source.name,
      type: source.type,
      config: config.success ? config.data : {},
      commitMessage,
      ...engine,
      ...(read && engine ? { onRead: readOf(read) } : {}),
    });
  }

  async getCopySource(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<{ copy: Evaluator; source: Evaluator }> {
    const copy = await this.getById({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    if (!copy.copiedFromEvaluatorId) {
      throw new EvaluatorIsNotCopyError(copy.id);
    }

    const source = await this.options.repository.findByIdAcrossProjects(copy.copiedFromEvaluatorId);

    if (!source) {
      throw new EvaluatorSourceNotFoundError(copy.copiedFromEvaluatorId);
    }

    return { copy, source };
  }

  getHistory(input: { evaluatorId: string; projectId: string }): Promise<EvaluatorHistoryEntry[]> {
    return this.options.history.listForEvaluator(input);
  }
}
