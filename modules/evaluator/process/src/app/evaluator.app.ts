/**
 * The evaluator module's application: what both doors call — the
 * `/api/evaluators` REST family and `evaluators.*` tRPC. A caller arrives
 * as `actorId`, never read from a session or a request here.
 */
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { PermissionDeniedError } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  AVAILABLE_EVALUATORS,
  codeEvaluatorConfigSchema,
  EvaluatorApi,
  evaluatorConfig,
  EvaluatorInvalidConfigError,
  EvaluatorSourcePermissionDeniedError,
  EvaluatorWorkflowEvaluatorExistsError,
  type EvaluatorProposal,
  type EvaluatorProposalInput,
  type EvaluatorTemplate,
  newEvaluatorId,
  type CodeEvaluatorExecutionInput,
  type Evaluator,
  type EvaluatorCascadeArchive,
  type EvaluatorConfig,
  type EvaluatorCopy,
  type EvaluatorCreateInput,
  type DecisionAsks,
  type EvaluatorEngineMoveInput,
  type EvaluatorEngineMoveReport,
  type EvaluatorHistoryEntry,
  type EvaluatorLineageScope,
  type EvaluatorIdOrSlugInput,
  type EvaluatorModelCount,
  type EvaluatorModelUse,
  type EvaluatorPromptConditions,
  type EvaluatorPromptConditionsQuery,
  type EvaluatorPushToCopiesResult,
  type EvaluatorRelatedEntities,
  type EvaluatorServerConfig,
  type EvaluatorSpendingPreview,
  type EvaluatorResultAugmentationInput,
  type EvaluatorSyncFromSourceResult,
  type EvaluatorType,
  type EvaluatorUpdateInput,
  type EvaluatorWithFields,
  type EvaluatorWorkflowPublish,
  type EvaluatorWorkflowRun,
  type EvaluatorWorkflowFields,
  type NativeEvaluatorExecutionInput,
  type ResolvedEvaluatorExecution,
  type SingleEvaluationResult,
  type AssignEvaluatorLabelInput,
  type EvaluatorCaller,
  type EvaluatorCreationAllowance,
  type EvaluatorLabel,
  type EvaluatorOnDefaultModel,
  type EvaluatorVersionRestore,
  type EvaluatorVersions,
  type EvaluatorVersionSelector,
  type JudgeExample,
  type JudgeExamplesHeld,
  type RemoveEvaluatorLabelInput,
  type RestoreEvaluatorVersionInput,
  EvaluatorTemplateNotFoundError,
  parseEvaluatorAddress,
  takesProjectModel,
  withCodeEvaluatorOutputFields,
} from "@langwatch/evaluator-contract";
import { preconditionMatchInputSchema } from "@langwatch/evaluator-contract/evaluation-types";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ValidationError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { ModelNotConfiguredError, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { openAiApiKey } from "@langwatch/secrets";
import type { Trace } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { EvaluatorChannels } from "../channels/evaluator.channels.ts";
import {
  buildEvaluatorWorkflowArchiveCascadePipeline,
  type EvaluatorWorkflowArchiveCascadePipeline,
} from "../eventing/evaluator-workflow-archive-cascade.pipeline.ts";
import type { EvaluatorRepositories } from "../repositories/evaluator.repositories.ts";
import { assertNotRetired } from "../rules/evaluator-fields.rules.ts";
import { evaluatorPlatformUrl } from "../rules/evaluator-platform-url.rules.ts";
import { checkWorkflowLink } from "../rules/evaluator-workflow-link.rules.ts";
import { findTraceIdsPassingPreconditions } from "../rules/precondition-trace-data.rules.ts";
import { EvaluatorCodeExecutionService } from "../services/evaluator-code-execution.service.ts";
import { EvaluatorCorrectionService } from "../services/evaluator-correction.service.ts";
import { EvaluatorCreationCapService } from "../services/evaluator-creation-cap.service.ts";
import {
  EvaluatorEngineMoveService,
  type EngineMoveTenantOutcome,
} from "../services/evaluator-engine-move.service.ts";
import { EvaluatorEngineService } from "../services/evaluator-engine.service.ts";
import { EvaluatorExampleService } from "../services/evaluator-example.service.ts";
import { EvaluatorGuardrailCheckService } from "../services/evaluator-guardrail-check.service.ts";
import { EvaluatorHistoryService } from "../services/evaluator-history.service.ts";
import { EvaluatorLabelService } from "../services/evaluator-label.service.ts";
import {
  EvaluatorLifecycleFactsService,
  type EvaluatorLifecycleSenders,
} from "../services/evaluator-lifecycle-facts.service.ts";
import { EvaluatorLinkedRowsService } from "../services/evaluator-linked-rows.service.ts";
import { EvaluatorPiiStartService } from "../services/evaluator-pii-start.service.ts";
import { EvaluatorReplicationService } from "../services/evaluator-replication.service.ts";
import { EvaluatorRestoreService } from "../services/evaluator-restore.service.ts";
import { EvaluatorSpendingService } from "../services/evaluator-spending.service.ts";
import { EvaluatorTemplateService } from "../services/evaluator-template.service.ts";
import { EvaluatorVersionService } from "../services/evaluator-version.service.ts";
import { EvaluatorWorkflowArchiveService } from "../services/evaluator-workflow-archive.service.ts";
import { EvaluatorWorkflowPinService } from "../services/evaluator-workflow-pin.service.ts";
import { EvaluatorWorkflowPublicationService } from "../services/evaluator-workflow-publication.service.ts";
import { EvaluatorWorkflowPublishCheckService } from "../services/evaluator-workflow-publish-check.service.ts";
import { EvaluatorWorkflowVersionService } from "../services/evaluator-workflow-version.service.ts";
import {
  EvaluatorService as EvaluatorRuntimeService,
  type EvaluatorServiceCreateInput,
} from "../services/evaluator.service.ts";
import type { EvaluatorBrowserApi } from "../transport/evaluator.trpc.ts";

/** The workflow rows an evaluator is entangled with, read through their owner. */
export interface EvaluatorGraph {
  /** The evaluator's linked workflow, scoped to the project and not archived. */
  findLinkedWorkflow: (
    input: Readonly<{ workflowId: string; projectId: string }>,
  ) => Promise<{ id: string; name: string } | null>;
  /** Archives the evaluator's linked workflow. */
  archiveLinkedWorkflow(
    input: Readonly<{ workflowId: string; projectId: string }>,
  ): Promise<{ id: string }>;
  /** Clones a workflow evaluator's workflow into the target project. */
  replicateEvaluatorWorkflow: (
    input: Readonly<{
      workflowId: string;
      sourceProjectId: string;
      targetProjectId: string;
      actorId: string;
    }>,
  ) => Promise<string>;
  /** Removes a workflow a replication created, when the evaluator insert fails. */
  deleteReplicatedWorkflow: (
    input: Readonly<{ workflowId: string; projectId: string }>,
  ) => Promise<void>;
}

type EvaluatorSetup = FeatureSetup<
  typeof EvaluatorModule.dependencies,
  EvaluatorServerConfig,
  EvaluatorRepositories,
  EvaluatorChannels
>;

/** What the app is built from, once the setup has assembled it. */
type EvaluatorAppParts = Readonly<{
  evaluators: EvaluatorRuntimeService;
  versions: EvaluatorVersionService;
  /** What a change moves the online evaluations that are on to, asked before it runs. */
  spending: EvaluatorSpendingService;
  labels: EvaluatorLabelService;
  modelProviders: ModelProviderApi;
  permissions: AuthzApi;
  graph: EvaluatorGraph;
  lifecycleFacts: EvaluatorLifecycleFactsService;
  publications: EvaluatorWorkflowPublicationService;
  /** The cloud Free cap on custom evaluators. */
  creationCaps: EvaluatorCreationCapService;
  publicBaseUrl: string | undefined;
  templates: EvaluatorTemplateService;
  workflowVersions: EvaluatorWorkflowVersionService;
  workflowPins: EvaluatorWorkflowPinService;
  workflowPublishes: EvaluatorWorkflowPublishCheckService;
  restores: EvaluatorRestoreService;
  /** The upgrade's move of langevals-run evaluators onto LangWatch engines. */
  engineMoves: EvaluatorEngineMoveService;
  /** The corrected results a judge learns from. */
  examples: EvaluatorExampleService;
  /** Asks for the accepted price where a write starts PII detection. */
  piiStart: EvaluatorPiiStartService;
}>;

export class EvaluatorModule implements EvaluatorApi, EvaluatorBrowserApi {
  static readonly contract = EvaluatorApi;
  static readonly config = evaluatorConfig;
  static readonly dependencies = {
    /** Answers whether the caller may act in a project that is not the request's. */
    permissions: AuthzApi,
    /** The trail one evaluator's change history is read off. */
    auditLog: AuditLogApi,
    /** Names the person behind each row of that history. */
    users: UserApi,
    /** The workflow rows an evaluator's fields, its guard, its run and its replication read. */
    workflows: WorkflowApi,
    /** Resolves the project's default and embeddings models. */
    modelProviders: ModelProviderApi,
    /** The project's organization and its projects, which the evaluator cap counts across. */
    projects: ProjectApi,
    /** The plan whose cloud Free evaluator cap a create is checked against. */
    plans: EntitlementApi,
    /** Whether a project's saves record the evaluator engine (online evaluations editor). */
    flags: FeatureFlagApi,
    /** Whether the PII model runs for a project, and whether its price is accepted. */
    privacy: DataPrivacyApi,
  };

  static readonly secrets = { openAi: openAiApiKey } as const;

  static async create(setup: EvaluatorSetup): Promise<EvaluatorModule> {
    const graph = EvaluatorLinkedRowsService.create({ workflows: setup.dependencies.workflows });
    const isOpenAiKeySet = await setup.secrets.into(EvaluatorModule.secrets.openAi, Boolean);

    return EvaluatorModule.createWithGraph(setup, graph, { isOpenAiKeySet });
  }

  /**
   * Split from {@link create} so a test can substitute a recording double for
   * the workflow graph without a real database — the graph interface
   * is this module's own seam, not a process member.
   */
  static createWithGraph(
    setup: EvaluatorSetup,
    graph: EvaluatorGraph,
    { isOpenAiKeySet }: Readonly<{ isOpenAiKeySet: boolean }> = { isOpenAiKeySet: false },
  ): EvaluatorModule {
    const { dependencies, repositories, channels, config } = setup;
    const engines = EvaluatorEngineService.create({
      flags: dependencies.flags,
      projects: dependencies.projects,
      corrections: EvaluatorCorrectionService.create({ corrections: channels.corrections }),
    });
    const versions = EvaluatorVersionService.create({
      repository: repositories.evaluators,
      users: dependencies.users,
      permissions: dependencies.permissions,
      auditLog: dependencies.auditLog,
    });
    const guardrails = EvaluatorGuardrailCheckService.create(channels);
    const labels = EvaluatorLabelService.create({
      repository: repositories.evaluators,
      versions,
      guardrails,
    });
    const evaluators = EvaluatorRuntimeService.create({
      versions,
      repository: repositories.evaluators,
      workflows: dependencies.workflows,
      history: EvaluatorHistoryService.create({
        auditLog: dependencies.auditLog,
        users: dependencies.users,
      }),
      codeExecution: EvaluatorCodeExecutionService.create({ workflows: dependencies.workflows }),
      generateId: (kind: string) => generate(kind).toString(),
      engines,
      guardrails,
    });

    const creationCaps = EvaluatorCreationCapService.create({
      plans: dependencies.plans,
      projects: dependencies.projects,
      evaluators: repositories.evaluators,
    });

    const lifecycleFacts = EvaluatorLifecycleFactsService.create();

    return new EvaluatorModule({
      evaluators,
      versions,
      spending: EvaluatorSpendingService.create({
        evaluators,
        versions,
        engines,
        monitors: channels.monitors,
      }),
      labels,
      creationCaps,
      modelProviders: dependencies.modelProviders,
      permissions: dependencies.permissions,
      graph,
      lifecycleFacts,
      publications: EvaluatorWorkflowPublicationService.create({
        workflows: dependencies.workflows,
        evaluators,
        creationCaps,
        versions,
        lifecycleFacts,
      }),
      publicBaseUrl: config.publicBaseUrl,
      templates: EvaluatorTemplateService.create({
        isEnabled: (projectId) => engines.isRecording(projectId),
        models: dependencies.modelProviders,
      }),
      workflowVersions: EvaluatorWorkflowVersionService.create({
        repository: repositories.evaluators,
        workflows: dependencies.workflows,
      }),
      workflowPins: EvaluatorWorkflowPinService.create({
        repository: repositories.evaluators,
        workflows: dependencies.workflows,
        guardrails,
      }),
      workflowPublishes: EvaluatorWorkflowPublishCheckService.create({
        repository: repositories.evaluators,
        versions,
        attached: channels.guardrails,
        guardrails,
      }),
      restores: EvaluatorRestoreService.create({
        repository: repositories.evaluators,
        workflows: dependencies.workflows,
        guardrails,
      }),
      engineMoves: EvaluatorEngineMoveService.create({
        repository: repositories.evaluators,
        projects: dependencies.projects,
        flags: dependencies.flags,
        privacy: dependencies.privacy,
        models: dependencies.modelProviders,
        isSaas: config.isSaas,
        isOpenAiKeySet,
      }),
      examples: EvaluatorExampleService.create({ repository: repositories.evaluators, engines }),
      piiStart: EvaluatorPiiStartService.create({
        repository: repositories.evaluators,
        versions,
        privacy: dependencies.privacy,
        channels: setup.channels,
      }),
    });
  }

  /** evaluator_lifecycle's senders, once the pipeline registers in this process. */
  connectLifecycle(senders: EvaluatorLifecycleSenders): void {
    this.#dependencies.lifecycleFacts.connect(senders);
  }

  /** Archives the evaluators a workflow backed once workflow records the archive (§9). */
  workflowArchiveCascadePipeline(): EvaluatorWorkflowArchiveCascadePipeline {
    return buildEvaluatorWorkflowArchiveCascadePipeline({
      evaluators: EvaluatorWorkflowArchiveService.create({
        evaluators: this.#dependencies.evaluators,
        versions: this.#dependencies.versions,
        lifecycleFacts: this.#dependencies.lifecycleFacts,
      }),
    });
  }

  #dependencies: EvaluatorAppParts;

  private constructor(dependencies: EvaluatorAppParts) {
    this.#dependencies = dependencies;
  }

  /** This module's own application, which the browser door reads through. */
  evaluators(): EvaluatorApi {
    return this;
  }

  /** Publishes a workflow as an evaluator, creating or renaming the evaluator that wraps it. */
  toggleSaveAsEvaluator(input: {
    workflowId: string;
    projectId: string;
    isEvaluator: boolean;
  }): Promise<void> {
    return this.#dependencies.publications.toggleSaveAsEvaluator(input);
  }

  /** Clears a workflow's evaluator flag and archives the evaluator that wrapped it. */
  disableAsEvaluator(input: {
    workflowId: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<void> {
    return this.#dependencies.publications.disableAsEvaluator(input);
  }

  /** Runs a code evaluator's program in the process's own code sandbox. */
  executeCode(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.#dependencies.evaluators.executeCode(input);
  }

  /** Runs a native evaluator through the NLP engine. */
  executeNative(input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.#dependencies.evaluators.executeNative(input);
  }

  /** Reshapes a native evaluator's raw result onto mapped data and dropped categories. */
  augmentResult(input: EvaluatorResultAugmentationInput): SingleEvaluationResult {
    return this.#dependencies.evaluators.augmentResult(input);
  }

  /** Resolves an evaluator by id or slug into what running it needs. */
  resolveForExecution(input: EvaluatorIdOrSlugInput): Promise<ResolvedEvaluatorExecution> {
    return this.#dependencies.evaluators.resolveForExecution(input);
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  countByModel(input: { models: readonly string[] }): Promise<EvaluatorModelCount[]> {
    return this.#dependencies.evaluators.countByModel(input);
  }

  findModelUses(input: { models: readonly string[] }): Promise<EvaluatorModelUse[]> {
    return this.#dependencies.evaluators.findModelUses(input);
  }

  findPromptConditions(
    input: EvaluatorPromptConditionsQuery,
  ): Promise<EvaluatorPromptConditions[]> {
    return this.#dependencies.evaluators.findPromptConditions(input);
  }

  findPinnedWorkflowVersionIds(): Promise<string[]> {
    return this.#dependencies.workflowVersions.findPinnedWorkflowVersionIds();
  }

  getAll(input: { projectId: string }): Promise<Evaluator[]> {
    return this.#dependencies.evaluators.getAll(input);
  }

  /** The project's evaluators that name no model of their own. */
  async findOnDefaultModel(input: { projectId: string }): Promise<EvaluatorOnDefaultModel[]> {
    const evaluators = await this.getAll(input);
    return evaluators
      .map(({ id, name, config }) => {
        const saved: EvaluatorConfig = { ...Object(config) };
        return {
          evaluatorId: id,
          name,
          usesChatModel: usesDefaultModel(saved),
          usesEmbeddingsModel: usesEmbeddingsModel(saved),
        };
      })
      .filter(({ usesChatModel, usesEmbeddingsModel }) => usesChatModel || usesEmbeddingsModel);
  }

  /** Every evaluator in the project, with its computed input fields. */
  async getAllWithFields(input: { projectId: string }): Promise<EvaluatorWithFields[]> {
    return this.#enrich({
      projectId: input.projectId,
      evaluators: await this.#dependencies.evaluators.getAllWithFields(input),
    });
  }

  /** One evaluator with its computed fields, or undefined. */
  async findByIdWithFields(input: {
    id: string;
    projectId: string;
  }): Promise<EvaluatorWithFields | undefined> {
    const found = await this.#dependencies.evaluators.findByIdWithFields(input);
    const [evaluator] = await this.#enrich({ projectId: input.projectId, evaluators: found });
    return evaluator;
  }

  /** One evaluator, or undefined. */
  async findById(input: { id: string; projectId: string }): Promise<Evaluator | undefined> {
    const [evaluator] = await this.#dependencies.evaluators.findById(input);
    return evaluator;
  }

  /** One evaluator, at a label or a version when one is asked for. */
  async getById(
    input: { id: string; projectId: string } & EvaluatorVersionSelector,
  ): Promise<Evaluator> {
    const { evaluator, pinned } = await this.#dependencies.versions.resolve({
      projectId: input.projectId,
      address: input.id,
      bySlug: false,
      label: input.label,
      version: input.version,
    });
    const [enriched] = await this.#enrich({ projectId: input.projectId, evaluators: [evaluator] });
    return { ...enriched!, version: pinned ?? enriched!.version };
  }

  /** Every version of the evaluator, newest first, with the labels on each. */
  listVersions(input: { evaluatorId: string; projectId: string }): Promise<EvaluatorVersions> {
    return this.#dependencies.versions.listVersions(input);
  }

  findRetiredTypes(
    input: EvaluatorLineageScope & { version?: number | null | undefined },
  ): Promise<string[]> {
    return this.#dependencies.versions.findRetiredTypes(input);
  }

  /** Saves a whole older version as the latest one, unless the evaluator already is that one. */
  async restoreVersion(
    input: RestoreEvaluatorVersionInput & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorVersionRestore> {
    await this.#dependencies.piiStart.assertRestore(input);
    return this.#dependencies.restores.restoreVersion(input);
  }

  async previewRestore(input: RestoreEvaluatorVersionInput): Promise<EvaluatorSpendingPreview> {
    await this.#dependencies.piiStart.assertRestore(input);
    await this.#dependencies.restores.assertRestorable(input);
    return this.#dependencies.spending.previewRestore(input);
  }

  /** Points a deploy label at one of the evaluator's versions. */
  async assignLabel(
    input: AssignEvaluatorLabelInput & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorLabel> {
    await this.#dependencies.piiStart.assertLabelMove(input);
    return this.#dependencies.labels.assignLabel(input);
  }

  async previewLabel(input: AssignEvaluatorLabelInput): Promise<EvaluatorSpendingPreview> {
    await this.#dependencies.piiStart.assertLabelMove(input);
    await this.#dependencies.labels.assertAssignable(input);
    return this.#dependencies.spending.previewLabel(input);
  }

  async removeLabel(input: RemoveEvaluatorLabelInput): Promise<void> {
    await this.#dependencies.piiStart.assertLabelMove({ ...input, version: null });
    return this.#dependencies.labels.removeLabel(input);
  }

  /** The evaluator at a label, or the latest when no label is given or the label points nowhere. */
  atLabelOrLatest(input: { evaluator: Evaluator; label: string | null }): Promise<Evaluator> {
    return this.#dependencies.versions.atLabelOrLatest(input);
  }

  /** Keeps a corrected result on the judge as an example, as a new version (ADR-283). */
  addJudgeExample(input: {
    projectId: string;
    evaluatorId: string;
    example: JudgeExample;
    caller: EvaluatorCaller;
  }): Promise<JudgeExamplesHeld> {
    return this.#dependencies.examples.add(input);
  }

  /** Brings the examples made from a correction in line with it, on every judge that holds one. */
  followJudgeExample(input: {
    projectId: string;
    annotationId: string;
    correction: Pick<JudgeExample, "expected" | "note"> | null;
    caller: EvaluatorCaller;
  }): Promise<void> {
    return this.#dependencies.examples.follow(input);
  }

  /** Takes the example made from this correction off the judge, as a new version. */
  removeJudgeExample(input: {
    projectId: string;
    evaluatorId: string;
    annotationId: string;
    caller: EvaluatorCaller;
  }): Promise<JudgeExamplesHeld> {
    return this.#dependencies.examples.remove(input);
  }

  /** The evaluator as given, with the variables the version it holds reads. */
  describeFields(input: { evaluator: Evaluator }): Promise<EvaluatorWithFields> {
    return this.#dependencies.evaluators.enrichWithFields(input);
  }

  /** The latest version, the labels and the people behind each row. */
  async #enrich<T extends Evaluator>(input: { projectId: string; evaluators: T[] }): Promise<T[]> {
    if (input.evaluators.length === 0) return [];
    const summaries = await this.#dependencies.versions.summaries({
      projectId: input.projectId,
      ids: input.evaluators.map((evaluator) => evaluator.id),
    });
    const people = await this.#dependencies.versions.peopleNamed(
      input.evaluators.flatMap((evaluator) =>
        [evaluator.createdById, evaluator.updatedById].filter(
          (id): id is string => typeof id === "string",
        ),
      ),
    );
    return input.evaluators.map((evaluator) => ({
      ...evaluator,
      version: summaries.get(evaluator.id)?.version ?? null,
      labels: summaries.get(evaluator.id)?.labels ?? [],
      createdBy: evaluator.createdById ? (people.get(evaluator.createdById) ?? null) : null,
      updatedBy: evaluator.updatedById ? (people.get(evaluator.updatedById) ?? null) : null,
    }));
  }

  /** One evaluator by its project-unique slug, or undefined. */
  async findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator | undefined> {
    const [evaluator] = await this.#dependencies.evaluators.findBySlug(input);
    return evaluator;
  }

  /** One evaluator by its project-unique slug. */
  getBySlug(input: { slug: string; projectId: string }): Promise<Evaluator> {
    return this.#dependencies.evaluators.getBySlug(input);
  }

  /**
   * Addressed by id, falling back to slug. This two-step lookup is the
   * feature's rule, not the REST door's — reimplementing it there could
   * answer differently for a slug that looks like an id.
   */
  async findByIdOrSlugWithFields(
    input: {
      idOrSlug: string;
      projectId: string;
    } & EvaluatorVersionSelector,
  ): Promise<EvaluatorWithFields | undefined> {
    const address = parseEvaluatorAddress(input.idOrSlug);
    if (address.hadSuffix || input.label !== void 0 || input.version !== void 0) {
      return this.#atVersionWithFields({ ...input, address: input.idOrSlug });
    }
    const byId = await this.findByIdWithFields({
      id: input.idOrSlug,
      projectId: input.projectId,
    });
    if (byId) return byId;

    const bySlug = await this.findBySlug({
      slug: input.idOrSlug,
      projectId: input.projectId,
    });
    if (!bySlug) return void 0;

    return this.findByIdWithFields({ id: bySlug.id, projectId: input.projectId });
  }

  async #atVersionWithFields(
    input: { address: string; projectId: string } & EvaluatorVersionSelector,
  ): Promise<EvaluatorWithFields> {
    const { evaluator, pinned } = await this.#dependencies.versions.resolve({
      projectId: input.projectId,
      address: input.address,
      bySlug: true,
      label: input.label,
      version: input.version,
    });
    const withFields = await this.#dependencies.evaluators.enrichWithFields({
      evaluator,
      version: pinned,
    });
    const [enriched] = await this.#enrich({ projectId: input.projectId, evaluators: [withFields] });
    return { ...enriched!, version: pinned ?? enriched!.version };
  }

  /** The evaluator already assigned to this workflow, if there is one. */
  listByWorkflow(input: { workflowId: string; projectId: string }): Promise<Evaluator[]> {
    return this.#dependencies.evaluators.findByWorkflow(input);
  }

  /** The entry-node fields a workflow evaluator maps trace data onto. */
  getWorkflowFields(input: { id: string; projectId: string }): Promise<EvaluatorWorkflowFields> {
    return this.#dependencies.evaluators.getWorkflowFields(input);
  }

  /** The workflow a cascade archive would take with the evaluator. */
  async getRelatedEntities(input: {
    id: string;
    projectId: string;
  }): Promise<EvaluatorRelatedEntities> {
    const evaluator = await this.findById(input);
    const workflow = evaluator?.workflowId
      ? await this.#dependencies.graph.findLinkedWorkflow({
          workflowId: evaluator.workflowId,
          projectId: input.projectId,
        })
      : null;

    return { workflow };
  }

  /**
   * The replicas of this evaluator the caller may read. A replica lives in
   * another project, so the list is filtered by what the caller holds THERE.
   */
  async getCopies(input: {
    evaluatorId: string;
    projectId: string;
    actorId: string;
  }): Promise<EvaluatorCopy[]> {
    const copies = await this.#dependencies.evaluators.getCopies(input);

    return this.#reachable(copies, input.actorId, "evaluations:view");
  }

  /** A copy and the evaluator it was copied from. */
  getCopySource(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<{ copy: Evaluator; source: Evaluator }> {
    return this.#dependencies.evaluators.getCopySource(input);
  }

  /** Recent audit-log history for one evaluator. */
  getHistory(input: { evaluatorId: string; projectId: string }): Promise<EvaluatorHistoryEntry[]> {
    return this.#dependencies.evaluators.getHistory(input);
  }

  // ── Writes ────────────────────────────────────────────────────────────────

  /**
   * Creates an evaluator within the plan's evaluator cap, refusing a code evaluator
   * with no program and a workflow that already answers for one. The system's own
   * creates (an upgrade step moving a project) are not a member's and are not capped.
   */
  async create(input: EvaluatorCreateInput): Promise<Evaluator> {
    await this.#assertTemplateShipped(input.template);
    if (input.caller?.type !== "system") {
      await this.#dependencies.creationCaps.assertCreationAllowed({ projectId: input.projectId });
    }
    return this.#createGuarded(input);
  }

  getCreationAllowance(input: { projectId: string }): Promise<EvaluatorCreationAllowance> {
    return this.#dependencies.creationCaps.getAllowance(input);
  }

  listTemplates(input: { projectId: string }): Promise<EvaluatorTemplate[]> {
    return this.#dependencies.templates.findAll(input);
  }

  async getTemplate(input: { templateId: string }): Promise<EvaluatorTemplate> {
    return this.#dependencies.templates.getById(input);
  }

  proposeTemplate(input: EvaluatorProposalInput): Promise<EvaluatorProposal> {
    return this.#dependencies.templates.propose(input);
  }

  /** A recorded template is one that shipped: a known id, at a version no newer than it has. */
  async #assertTemplateShipped(template: EvaluatorCreateInput["template"]): Promise<void> {
    if (!template) return;
    const shipped = await this.getTemplate({ templateId: template.id });
    if (template.version > shipped.version) throw new EvaluatorTemplateNotFoundError(template.id);
  }

  /** The create guards without the plan's cap, which a copy asks for itself. */
  async #createGuarded(input: EvaluatorServiceCreateInput): Promise<Evaluator> {
    if (input.type === "code") assertCodeEvaluatorConfig(input.id, input.config);

    if (input.workflowId) {
      const [existing] = await this.listByWorkflow({
        workflowId: input.workflowId,
        projectId: input.projectId,
      });

      if (existing) {
        throw new EvaluatorWorkflowEvaluatorExistsError({
          workflowId: input.workflowId,
          evaluatorName: existing.name,
        });
      }
    }

    return this.#recordCreated(await this.#dependencies.evaluators.create(input));
  }

  /** Records `lw.evaluator.created` after the row's own transaction has committed. */
  async #recordCreated(evaluator: Evaluator): Promise<Evaluator> {
    await this.#dependencies.lifecycleFacts.recordEvaluatorCreated({
      projectId: evaluator.projectId,
      evaluatorId: evaluator.id,
    });
    return evaluator;
  }

  /**
   * Creates an evaluator for the public API. A built-in one runs on the project's
   * resolved models, the embeddings model optional where the default is not; a code
   * or workflow one needs no model and is stored exactly as the editor stores it.
   */
  async createWithResolvedDefaults(input: {
    projectId: string;
    name: string;
    type?: EvaluatorType;
    config: EvaluatorConfig;
    workflowId?: string;
    id?: string;
    failOn?: readonly string[];
    decisionAsks?: DecisionAsks;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    const type = input.type ?? "evaluator";
    const link = checkWorkflowLink({ type, workflowId: input.workflowId });
    if (!link.isRight) throw new ValidationError(link.message, link.refusal);
    await this.#dependencies.creationCaps.assertCreationAllowed({ projectId: input.projectId });
    if (type !== "evaluator") {
      const created = await this.#createGuarded({
        id: input.id ?? newEvaluatorId(),
        projectId: input.projectId,
        name: input.name,
        type,
        config: type === "code" ? withCodeEvaluatorOutputFields(input.config) : input.config,
        ...(input.workflowId !== void 0 && { workflowId: input.workflowId }),
        ...(input.failOn !== void 0 && { failOn: input.failOn }),
        ...(input.decisionAsks !== void 0 && { decisionAsks: input.decisionAsks }),
        caller: input.caller,
      });
      // Flagged only once the row exists: a refused create (workflow_not_found included, from
      // the create's project-scoped lookup) leaves the workflow as it was. A flag write that
      // fails here leaves the evaluator listed as a component until the Studio switch is used.
      if (input.workflowId !== void 0) {
        await this.#dependencies.publications.markAsEvaluator({
          workflowId: input.workflowId,
          projectId: input.projectId,
        });
      }
      return created;
    }
    // Before any model is resolved: with none set up, that refusal would hide this one.
    assertNotRetired(input.config);
    const [resolvedDefault, resolvedEmbedding] = await Promise.all([
      this.#resolveDefaultModel(input.projectId, input.config),
      this.#resolveEmbeddingsModel(input.projectId, input.config),
    ]);

    const created = await this.#dependencies.evaluators.createWithDefaults({
      id: input.id ?? newEvaluatorId(),
      projectId: input.projectId,
      name: input.name,
      type: "evaluator",
      config: input.config,
      ...(input.failOn !== void 0 && { failOn: input.failOn }),
      ...(input.decisionAsks !== void 0 && { decisionAsks: input.decisionAsks }),
      caller: input.caller,
      resolved: {
        defaultModel: resolvedDefault?.model ?? null,
        embeddingsModel: resolvedEmbedding?.model ?? null,
      },
    });
    return this.#recordCreated(created);
  }

  /** Creates an evaluator against models already resolved by the caller. */
  async createWithDefaults(input: EvaluatorCreateInput): Promise<Evaluator> {
    await this.#assertTemplateShipped(input.template);
    await this.#dependencies.creationCaps.assertCreationAllowed({ projectId: input.projectId });
    return this.#recordCreated(await this.#dependencies.evaluators.createWithDefaults(input));
  }

  /** Updates an evaluator, refusing a code evaluator that carries no program. */
  async update(input: EvaluatorUpdateInput): Promise<Evaluator> {
    if (input.data.type === "code" && input.data.config !== void 0) {
      assertCodeEvaluatorConfig(input.id, input.data.config);
    }
    if (input.caller?.type !== "system") {
      const { id: evaluatorId, projectId, data } = input;
      await this.#dependencies.piiStart.assertNewVersion({ evaluatorId, projectId, next: data });
    }

    return this.#dependencies.evaluators.update(input);
  }

  /** The PII price is left to the save, which may switch the check off before it asks. */
  async checkUpdate(input: EvaluatorUpdateInput): Promise<void> {
    if (input.data.type === "code" && input.data.config !== void 0) {
      assertCodeEvaluatorConfig(input.id, input.data.config);
    }

    return this.#dependencies.evaluators.checkUpdate(input);
  }

  async previewUpdate(input: EvaluatorUpdateInput): Promise<EvaluatorSpendingPreview> {
    const { id: evaluatorId, projectId, data } = input;
    await this.#dependencies.piiStart.assertNewVersion({ evaluatorId, projectId, next: data });
    await this.checkUpdate(input);
    return this.#dependencies.spending.previewUpdate(input);
  }

  /** Pins a workflow evaluator to the version its workflow publishes now. */
  useWorkflowVersion(input: {
    id: string;
    projectId: string;
    workflowVersionId?: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    return this.#dependencies.workflowPins.useWorkflowVersion(input);
  }

  /** Unpins a workflow evaluator, so it follows each version its workflow publishes. */
  followLatestWorkflowVersion(input: {
    id: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    return this.#dependencies.workflowPins.followLatestWorkflowVersion(input);
  }

  /** Refuses an unpublish while a guardrail runs an evaluator on the workflow, pinned or not. */
  assertWorkflowUnpublishable(
    input: Omit<EvaluatorWorkflowPublish, "workflowVersionId">,
  ): Promise<void> {
    return this.#dependencies.workflowPublishes.assertUnpublishable(input);
  }

  /** Refuses a publish that would stop a guardrail on an evaluator following the workflow. */
  assertWorkflowPublishable(input: EvaluatorWorkflowPublish): Promise<void> {
    return this.#dependencies.workflowPublishes.assertPublishable(input);
  }

  /** The workflow version a run of the workflow as an evaluator uses. */
  resolveWorkflowVersion(input: {
    projectId: string;
    workflowId: string;
    evaluatorId?: string;
    version?: number | null;
  }): Promise<EvaluatorWorkflowRun> {
    return this.#dependencies.workflowVersions.resolveWorkflowVersion(input);
  }

  /** Soft-deletes an evaluator; a labelled one needs `evaluators:deploy` of the caller. */
  async archive(input: {
    id: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator> {
    await this.#dependencies.versions.assertDeletable({
      projectId: input.projectId,
      evaluatorId: input.id,
      caller: input.caller,
    });
    return this.#dependencies.evaluators.archive({ id: input.id, projectId: input.projectId });
  }

  /**
   * Archives the evaluator and its linked workflow, then records `lw.evaluator.deleted`:
   * monitor removes the monitors that ran it from its own side, after a lag (R7).
   */
  async cascadeArchive(input: {
    id: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<EvaluatorCascadeArchive> {
    const scope = { id: input.id, projectId: input.projectId };
    const evaluator = await this.#dependencies.evaluators.getById(scope);
    await this.#dependencies.versions.assertDeletable({
      projectId: input.projectId,
      evaluatorId: input.id,
      caller: input.caller,
    });
    const archivedEvaluator = await this.#dependencies.evaluators.archive(scope);
    const archivedWorkflow = evaluator.workflowId
      ? await this.#dependencies.graph.archiveLinkedWorkflow({
          workflowId: evaluator.workflowId,
          projectId: input.projectId,
        })
      : null;
    await this.#dependencies.lifecycleFacts.recordEvaluatorDeleted({
      projectId: input.projectId,
      evaluatorId: input.id,
    });

    return { evaluator: archivedEvaluator, archivedWorkflow };
  }

  /** Replicates the evaluator, and the workflow backing it, into another project. */
  async copy(input: {
    evaluatorId: string;
    projectId: string;
    sourceProjectId: string;
    newEvaluatorId: string;
    actorId: string;
    shouldCheckEvaluatorCap?: boolean;
  }): Promise<Evaluator> {
    const permitted = await this.#dependencies.permissions.hasPermission({
      userId: input.actorId,
      permission: "evaluations:manage",
      projectId: input.sourceProjectId,
    });

    if (!permitted) throw new EvaluatorSourcePermissionDeniedError(input.sourceProjectId);
    if (input.shouldCheckEvaluatorCap !== false) {
      await this.#dependencies.creationCaps.assertCreationAllowed({
        projectId: input.projectId,
        operatorId: input.actorId,
      });
    }

    return EvaluatorReplicationService.create({
      replicateEvaluatorWorkflow: (replication) =>
        this.#dependencies.graph.replicateEvaluatorWorkflow({
          ...replication,
          actorId: input.actorId,
        }),
      deleteReplicatedWorkflow: (replication) =>
        this.#dependencies.graph.deleteReplicatedWorkflow(replication),
    }).copyToProject({
      evaluators: {
        findById: (lookup) => this.findById(lookup),
        create: (copy) => this.#createGuarded(copy),
      },
      evaluatorId: input.evaluatorId,
      sourceProjectId: input.sourceProjectId,
      targetProjectId: input.projectId,
      newEvaluatorId: input.newEvaluatorId,
    });
  }

  /**
   * Pushes the source evaluator's config onto the named replicas, but only
   * into the projects the caller may write, which the service is told rather
   * than left to assume.
   */
  async pushToCopies(input: {
    projectId: string;
    evaluatorId: string;
    copyIds?: string[];
    actorId: string;
  }): Promise<EvaluatorPushToCopiesResult> {
    const copies = await this.#dependencies.evaluators.getCopies(input);
    const selected = input.copyIds
      ? copies.filter((copy) => input.copyIds?.includes(copy.id))
      : copies;
    const writable = await this.#reachable(selected, input.actorId, "evaluations:manage");
    const source = await this.#dependencies.evaluators.getById({
      id: input.evaluatorId,
      projectId: input.projectId,
    });
    for (const { id: evaluatorId, projectId } of writable) {
      const next = { type: source.type, config: source.config, engine: source.engine };
      await this.#dependencies.piiStart.assertNewVersion({ evaluatorId, projectId, next });
    }

    return this.#dependencies.evaluators.pushToCopies({
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      source,
      ...(input.copyIds !== void 0 && { copyIds: input.copyIds }),
      allowedProjectIds: writable.map((copy) => copy.projectId),
    });
  }

  /** Pulls a copy back into line with the evaluator it came from. */
  async syncFromSource(input: {
    projectId: string;
    evaluatorId: string;
    actorId: string;
  }): Promise<EvaluatorSyncFromSourceResult> {
    const { source } = await this.#dependencies.evaluators.getCopySource(input);
    const permitted = await this.#dependencies.permissions.hasPermission({
      userId: input.actorId,
      permission: "evaluations:manage",
      projectId: source.projectId,
    });

    if (!permitted) {
      throw new PermissionDeniedError({
        permission: "evaluations:manage",
        scope: { type: "project", id: source.projectId },
        denialReason: "no-grant",
      });
    }
    await this.#dependencies.piiStart.assertNewVersion({
      evaluatorId: input.evaluatorId,
      projectId: input.projectId,
      next: { type: source.type, config: source.config, engine: source.engine },
    });

    return this.#dependencies.evaluators.syncFromSource({
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      source,
    });
  }

  /** The copies whose own project the caller holds `permission` on. */
  async #reachable(
    copies: EvaluatorCopy[],
    actorId: string,
    permission: "evaluations:view" | "evaluations:manage",
  ): Promise<EvaluatorCopy[]> {
    const decisions = await Promise.all(
      copies.map((copy) =>
        this.#dependencies.permissions.hasPermission({
          userId: actorId,
          permission,
          projectId: copy.projectId,
        }),
      ),
    );

    return copies.filter((_, index) => decisions[index] === true);
  }

  /** Null only when the project has no default model AND the evaluator needs none. */
  async #resolveDefaultModel(
    projectId: string,
    config: EvaluatorConfig,
  ): Promise<{ model: string } | null> {
    try {
      return await this.#dependencies.modelProviders.resolveModelForFeature({
        projectId,
        featureKey: "evaluator.create_default",
      });
    } catch (error) {
      if (error instanceof ModelNotConfiguredError && !usesDefaultModel(config)) return null;
      throw error;
    }
  }

  /**
   * Null only when the project has no default AND the evaluator needs none
   * (#7556); otherwise absence stays a failure rather than silently falling
   * back to the catalog at RUN time.
   */
  async #resolveEmbeddingsModel(
    projectId: string,
    config: EvaluatorConfig,
  ): Promise<{ model: string } | null> {
    try {
      return await this.#dependencies.modelProviders.resolveModelForFeature({
        projectId,
        featureKey: "analytics.topic_clustering_embeddings",
      });
    } catch (error) {
      if (error instanceof ModelNotConfiguredError && !usesEmbeddingsModel(config)) return null;
      throw error;
    }
  }

  // ── the platform's own links ──────────────────────────────────────────────

  /**
   * The platform's own address for one evaluator resource. A deployment that
   * serves this family but named no public origin refuses by name.
   */
  platformUrl(input: { projectSlug: string; path: string }): string {
    if (this.#dependencies.publicBaseUrl === undefined) {
      throw new Error(
        "The evaluators REST family was asked for a platform link, but this deployment named no public base URL",
      );
    }

    return evaluatorPlatformUrl({ publicBaseUrl: this.#dependencies.publicBaseUrl, ...input });
  }

  /** Main refused an unknown evaluator type or a malformed precondition as invalid input. */
  async findTraceIdsPassingPreconditions(input: {
    evaluatorType: string;
    preconditions: unknown;
    traces: readonly Trace[];
  }): Promise<string[]> {
    const parsed = preconditionMatchInputSchema.safeParse(input);
    if (!parsed.success) throw ValidationError.fromZodError(parsed.error);
    const { evaluatorType, preconditions } = parsed.data;
    const { traces } = input;

    return findTraceIdsPassingPreconditions({
      evaluatorType,
      preconditions,
      traces,
    });
  }

  /** Moves the project's langevals-run evaluators onto LangWatch engines; system-only. */
  moveToEngines(input: EvaluatorEngineMoveInput): Promise<EvaluatorEngineMoveReport> {
    return this.#dependencies.engineMoves.moveToEngines(input);
  }

  /** The `evaluator:move-to-engines` tenant step's pass over one organization. */
  moveOrganizationToEngines(args: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<EngineMoveTenantOutcome> {
    return this.#dependencies.engineMoves.migrateOrganization(args);
  }
}

/** The settings the evaluator type declares, or none for a type the catalogue does not describe. */
function declaredSettings(config: EvaluatorConfig): Record<string, { default: unknown }> {
  const evaluatorType = typeof config.evaluatorType === "string" ? config.evaluatorType : void 0;
  if (!evaluatorType) return {};

  const definition = AVAILABLE_EVALUATORS[evaluatorType as keyof typeof AVAILABLE_EVALUATORS];
  if (!definition || !("settings" in definition)) return {};

  return definition.settings as Record<string, { default: unknown }>;
}

/** Whether the evaluator being created names its own model for this setting. */
function namesModel(config: EvaluatorConfig, setting: "model" | "embeddings_model"): boolean {
  const settings = config.settings as Record<string, unknown> | null | undefined;
  const named = settings?.[setting];
  return typeof named === "string" && named.trim() !== "";
}

/** Whether the evaluator type declares an embeddings model that this one does not name. */
function usesEmbeddingsModel(config: EvaluatorConfig): boolean {
  return "embeddings_model" in declaredSettings(config) && !namesModel(config, "embeddings_model");
}

/** Whether this evaluator takes the project's chat model: a fixed or a named one does not. */
function usesDefaultModel(config: EvaluatorConfig): boolean {
  if (namesModel(config, "model")) return false;
  const model = declaredSettings(config).model;
  return model !== undefined && takesProjectModel(model);
}

/** Code evaluators carry their program on `config`; nothing else can run one. */
function assertCodeEvaluatorConfig(evaluatorId: string, config: unknown): void {
  if (codeEvaluatorConfigSchema.validate(config)) return;

  throw new EvaluatorInvalidConfigError(evaluatorId);
}
