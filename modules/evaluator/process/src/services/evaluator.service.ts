import {
  AVAILABLE_EVALUATORS,
  codeEvaluatorConfigSchema,
  type CodeEvaluatorExecutionInput,
  evaluatorConfigSchema,
  evaluatorIdOrSlugInputSchema,
  evaluatorTypeSchema,
  fieldType,
  getEvaluatorDefaultSettings,
  standardEvaluatorOutputFields,
  type Evaluator,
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
import {
  WorkflowVersionNotFoundError,
  type WorkflowApi,
  type WorkflowEvaluatorFields,
} from "@langwatch/workflow-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import type { EvaluatorCodeExecution } from "./evaluator-code-execution.service.ts";
import { EvaluatorCodeService } from "./evaluator-code.service.ts";
import type { EvaluatorEngineService } from "./evaluator-engine.service.ts";
import { EvaluatorExecutionService } from "./evaluator-execution.service.ts";
import type { EvaluatorHistoryService } from "./evaluator-history.service.ts";
import { EvaluatorNativeService } from "./evaluator-native.service.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";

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
};

/** A create as the process writes it: a copy names the evaluator whose engine it carries. */
export type EvaluatorServiceCreateInput = EvaluatorCreateInput & {
  /** The source of a copy; its engine is carried as it is, failing answers and asks included. */
  engineFrom?: Evaluator;
};

function evaluatorResultFieldType(identifier: string): string {
  if (identifier === "score") return "float";
  if (identifier === "passed") return "bool";

  return "str";
}

/** The evaluator runtime this module composes over its own repository. */
function codeEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const config = codeEvaluatorConfigSchema.safeParse(evaluator.config);

  return {
    ...evaluator,
    fields: config.success ? config.data.inputs : [],
    outputFields: config.success ? config.data.outputs : [...standardEvaluatorOutputFields],
  };
}

function builtInEvaluatorWithFields(evaluator: Evaluator): EvaluatorWithFields {
  const evaluatorConfig = evaluatorConfigSchema.safeParse(evaluator.config);
  const evaluatorType =
    evaluatorConfig.success && typeof evaluatorConfig.data.evaluatorType === "string"
      ? evaluatorConfig.data.evaluatorType
      : undefined;
  const definition = evaluatorType
    ? AVAILABLE_EVALUATORS[evaluatorType as keyof typeof AVAILABLE_EVALUATORS]
    : undefined;
  const fields: EvaluatorField[] = definition
    ? [
        ...definition.requiredFields.map((identifier) => ({
          identifier,
          type: fieldType(identifier),
        })),
        ...definition.optionalFields.map((identifier) => ({
          identifier,
          type: fieldType(identifier),
          optional: true,
        })),
      ]
    : [];
  const outputFields = definition
    ? Object.keys(definition.result).map((identifier) => ({
        identifier,
        type: evaluatorResultFieldType(identifier),
      }))
    : [...standardEvaluatorOutputFields];

  return {
    ...evaluator,
    fields,
    outputFields: outputFields.length ? outputFields : [...standardEvaluatorOutputFields],
  };
}

export class EvaluatorService {
  private readonly code: EvaluatorCodeService;
  private readonly native = EvaluatorNativeService.create();
  private readonly execution: EvaluatorExecutionService;

  static create(options: EvaluatorServiceOptions): EvaluatorService {
    return new EvaluatorService(options);
  }

  private constructor(private readonly options: EvaluatorServiceOptions) {
    this.code = EvaluatorCodeService.create(options);
    this.execution = EvaluatorExecutionService.create(options);
  }

  executeNative(input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.native.execute(input);
  }

  augmentResult(input: EvaluatorResultAugmentationInput): SingleEvaluationResult {
    return this.native.augment(input);
  }

  executeCode(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.code.execute(input);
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
    const parsed = evaluatorIdOrSlugInputSchema.parse(input);

    return this.execution.resolve(parsed);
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

    // A workflow evaluator runs the version its workflow publishes when it is made, until moved.
    let workflowVersionId: string | null = null;
    if (input.workflowId) {
      const workflow = await this.options.workflows.getById({
        id: input.workflowId,
        projectId: input.projectId,
        includeVersion: false,
      });
      workflowVersionId = workflow.publishedId;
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
      ...(parsed.data === "workflow" && workflowVersionId ? { workflowVersionId } : {}),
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

  async update(input: EvaluatorUpdateInput): Promise<Evaluator> {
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

    // Moving to another workflow runs the version that workflow publishes now.
    let workflowVersionId: string | null | undefined;
    if (input.data.workflowId) {
      const workflow = await this.options.workflows.getById({
        id: input.data.workflowId,
        projectId: input.projectId,
        includeVersion: false,
      });
      if (input.data.workflowId !== existing.workflowId) workflowVersionId = workflow.publishedId;
    }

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
    return this.options.repository.update({
      id: input.id,
      projectId: input.projectId,
      data: input.data,
      commitMessage: input.commitMessage,
      author: evaluatorWriteAuthorOf(input.caller),
      ...(workflowVersionId === undefined ? {} : { workflowVersionId }),
      ...engine,
    });
  }

  async archive(input: { id: string; projectId: string }): Promise<Evaluator> {
    await this.getById(input);

    return this.options.repository.archive(input);
  }

  async enrichWithFields(evaluator: Evaluator): Promise<EvaluatorWithFields> {
    if (evaluator.type === "workflow" && evaluator.workflowId) {
      const workflow = await this.#workflowFields({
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
        ...(workflow.published !== undefined
          ? { publishedWorkflowVersion: workflow.published }
          : {}),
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

    const workflow = await this.#workflowFields({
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

  /** The pinned version's fields; a pin to a version the workflow no longer holds reads current. */
  async #workflowFields(input: {
    workflowId: string;
    projectId: string;
    versionId: string | null;
  }): Promise<WorkflowEvaluatorFields> {
    try {
      return await this.options.workflows.getFields(input);
    } catch (error) {
      if (!(error instanceof WorkflowVersionNotFoundError) || !input.versionId) throw error;
      return this.options.workflows.getFields({ ...input, versionId: null });
    }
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
    await this.#writeFromSource({
      copy,
      source,
      commitMessage: "Synced from the source evaluator",
    });

    return { ok: true };
  }

  /** Writes the source's name, config and engine onto one copy, as a push or a sync does. */
  async #writeFromSource({
    copy,
    source,
    commitMessage,
  }: {
    copy: Pick<Evaluator, "id" | "projectId">;
    source: Evaluator;
    commitMessage: string;
  }): Promise<void> {
    const config = evaluatorConfigSchema.safeParse(source.config);
    const engine = await this.options.engines?.forCopy({
      projectId: copy.projectId,
      source,
    });
    await this.options.repository.updateNameAndConfig({
      id: copy.id,
      projectId: copy.projectId,
      name: source.name,
      config: config.success ? config.data : {},
      commitMessage,
      ...engine,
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
