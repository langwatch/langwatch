import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  EVALUATOR_ENGINE_MOVE_UNREADABLE_REASONS,
  EVALUATOR_ENGINE_MOVE_WAITING_REASONS,
  isRetiredEvaluatorType,
  type Evaluator,
  type EvaluatorEngineMoveInput,
  type EvaluatorEngineMoveItem,
  type EvaluatorEngineMoveReport,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { fromDate } from "@langwatch/time";

import type {
  EngineMoveLeftLabel,
  EvaluatorRepository,
  EvaluatorVersionRecord,
} from "../repositories/evaluator.repository.ts";
import { engineMovePlanOf } from "../rules/evaluator-engine-move.rules.ts";
import {
  EvaluatorEngineMoveTargetService,
  type MoveTarget,
  type ProjectReads,
} from "./evaluator-engine-move-target.service.ts";
import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "./evaluator-engine.service.ts";

/** A write that found the row changed reads it again, this many times at most. */
const STALE_ATTEMPTS = 3;

type Deps = Readonly<{
  repository: Pick<
    EvaluatorRepository,
    "findAll" | "findById" | "findVersion" | "findLabels" | "appendEngineMove"
  >;
  projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization">;
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  /** Whether the project may run the PII evaluator on the PII model, as the evaluation asks. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
  /** The model a moved check names, and whether the project has Azure Safety keys. */
  models: Pick<
    ModelProviderApi,
    | "resolveDecisionModel"
    | "listDecisionModelsForProject"
    | "resolveModelForFeature"
    | "assertEvaluatorModelEnabled"
    | "getExecutionProviders"
  >;
  /** The hosted product: a project waits for its editor flag there; self-hosted moves anyway. */
  isSaas: boolean;
  /** Whether the install has the OpenAI key its moderation checks ran on. */
  isOpenAiKeySet: boolean;
}>;

/** A project the organization pass did not move, as the monitor move reports it too. */
export type EngineMoveHeldProject = {
  projectId: string;
  reason: "editor_flag_off" | "editor_flag_unreadable";
};

/** One organization pass's outcome, in the shape a tenant step returns. */
export type EngineMoveTenantOutcome =
  | { status: "finalized"; report: EngineMoveTenantReport }
  | { status: "migrated"; heldReason?: "person" | "pending"; report: EngineMoveTenantReport };
export type EngineMoveTenantReport = EvaluatorEngineMoveReport & {
  /** How many live projects it had; none, and its first project opens it again. */
  projects?: number;
  held: EngineMoveHeldProject[];
  aborted?: true;
};

/** One attempt at one evaluator: its report item, not a candidate, or a stale write to retry. */
type MoveAttempt =
  | { kind: "item"; item: EvaluatorEngineMoveItem }
  | { kind: "not_candidate" }
  | { kind: "stale" };

type MoveItemBase = Pick<EvaluatorEngineMoveItem, "projectId" | "evaluatorId" | "before">;

/**
 * Moves a project's langevals-run evaluators onto LangWatch engines: one version authored by the
 * system each, the latest version's labels following it. Level-triggered: an evaluator already on
 * its engine is reported, never written again. A dry run writes nothing.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
export class EvaluatorEngineMoveService {
  static create(deps: Deps): EvaluatorEngineMoveService {
    return new EvaluatorEngineMoveService(deps, EvaluatorEngineMoveTargetService.create(deps));
  }

  private constructor(
    private readonly deps: Deps,
    private readonly targets: EvaluatorEngineMoveTargetService,
  ) {}

  async moveToEngines(input: EvaluatorEngineMoveInput): Promise<EvaluatorEngineMoveReport> {
    return { items: await this.#moveProject(input) };
  }

  async #moveProject({
    projectId,
    evaluatorIds,
    onlyRetired = false,
    monitorParameters,
    dryRun,
  }: EvaluatorEngineMoveInput): Promise<EvaluatorEngineMoveItem[]> {
    const wanted = evaluatorIds ? new Set(evaluatorIds) : null;
    const evaluators = (await this.deps.repository.findAll({ projectId }))
      .filter((evaluator) => !wanted || wanted.has(evaluator.id))
      .filter((evaluator) => !onlyRetired || namesRetiredType(evaluator))
      .toSorted((a, b) => a.id.localeCompare(b.id));
    const reads = this.targets.projectReads(projectId);
    const items: EvaluatorEngineMoveItem[] = [];
    for (const evaluator of evaluators) {
      const item = await this.#moveOne({
        evaluator,
        dryRun,
        reads,
        monitorParameters: monitorParameters && (monitorParameters[evaluator.id] ?? []),
      });
      if (item) items.push(item);
    }
    return items;
  }

  /**
   * One organization: every live project moved, or held on Cloud while its editor flag is off. An
   * archived project has no scope to read its models in, and runs nothing.
   */
  async migrateOrganization({
    tenantId: organizationId,
    signal,
  }: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<EngineMoveTenantOutcome> {
    const projectIds = await this.deps.projects.findLiveNonGovernanceIdsByOrganization({
      organizationId,
    });
    const report: EngineMoveTenantReport = { items: [], held: [] };
    report.projects = projectIds.length;
    for (const projectId of projectIds.toSorted()) {
      if (signal?.aborted) {
        return { status: "migrated", heldReason: "pending", report: { ...report, aborted: true } };
      }
      const gate = await this.#editorGate({ projectId, organizationId });
      if (gate.kind === "held") {
        report.held.push({ projectId, reason: gate.reason });
        continue;
      }
      report.items.push(...(await this.#moveProject({ projectId, dryRun: false })));
    }
    return tenantOutcomeOf(report);
  }

  /** Cloud moves a project only once its editor flag is on; self-hosted moves every project. */
  async #editorGate({
    projectId,
    organizationId,
  }: {
    projectId: string;
    organizationId: string;
  }): Promise<{ kind: "open" } | { kind: "held"; reason: EngineMoveHeldProject["reason"] }> {
    if (!this.deps.isSaas) return { kind: "open" };
    const state = await this.deps.flags.resolveEnabledState(ONLINE_EVALUATIONS_EDITOR_FLAG, {
      kind: "project",
      projectId,
      organizationId,
    });
    if (state === "on") return { kind: "open" };
    return { kind: "held", reason: state === "off" ? "editor_flag_off" : "editor_flag_unreadable" };
  }

  async #moveOne({
    evaluator: read,
    ...pass
  }: {
    evaluator: Evaluator;
    dryRun: boolean;
    reads: ProjectReads;
    monitorParameters: readonly unknown[] | undefined;
  }): Promise<EvaluatorEngineMoveItem | null> {
    let evaluator = read;
    for (let attempt = 1; attempt <= STALE_ATTEMPTS; attempt += 1) {
      const result = await this.#attempt({ evaluator, ...pass });
      if (result.kind === "item") return result.item;
      if (result.kind === "not_candidate") return null;
      const reread = await this.deps.repository.findById({
        id: read.id,
        projectId: read.projectId,
      });
      if (!reread) return null;
      evaluator = reread;
    }
    throw new Error(
      `Evaluator ${read.id} kept changing while the upgrade moved it to its engine; retry the step`,
    );
  }

  async #attempt({
    evaluator,
    dryRun,
    reads,
    monitorParameters,
  }: {
    evaluator: Evaluator;
    dryRun: boolean;
    reads: ProjectReads;
    monitorParameters: readonly unknown[] | undefined;
  }): Promise<MoveAttempt> {
    const { type, config } = evaluator;
    const plan = engineMovePlanOf({ type, config, monitorParameters });
    if (plan.kind === "not_candidate") return { kind: "not_candidate" };
    const { projectId, id: evaluatorId } = evaluator;
    const latest = await this.deps.repository.findVersion({ projectId, evaluatorId });
    const base: MoveItemBase = {
      projectId,
      evaluatorId,
      before: {
        evaluatorType: plan.evaluatorType,
        engineKind: (latest ? latest.engine : evaluator.engine)?.kind ?? null,
        version: latest?.version ?? null,
      },
    };
    const target = await this.targets.targetOf({ evaluator, plan, latest, reads });
    if (target.kind !== "write") return { kind: "item", item: unwrittenItemOf({ base, target }) };
    const after = {
      evaluatorType: target.evaluatorType,
      engineKind: target.engine.kind,
      version: null,
    };
    if (dryRun) {
      const labels = await this.#labelsOf({ projectId, evaluatorId, latest });
      return { kind: "item", item: { ...base, outcome: "moved", reason: null, after, ...labels } };
    }
    const written = await this.deps.repository.appendEngineMove({
      id: evaluatorId,
      projectId,
      readUpdatedAt: fromDate(evaluator.updatedAt),
      readLatestVersion: latest?.version ?? null,
      read: { config: evaluator.config, engine: evaluator.engine },
      config: target.config,
      engine: target.engine,
      commitMessage: target.commitMessage,
    });
    if (written.kind === "stale") return { kind: "stale" };
    const { labelsMoved, labelsLeft, version } = written;
    return {
      kind: "item",
      item: {
        ...base,
        outcome: "moved",
        reason: null,
        after: { ...after, version },
        labelsMoved,
        labelsLeft,
      },
    };
  }

  /** The labels a dry run would move (those on the latest version) and leave. */
  async #labelsOf({
    projectId,
    evaluatorId,
    latest,
  }: {
    projectId: string;
    evaluatorId: string;
    latest: EvaluatorVersionRecord | undefined;
  }): Promise<{ labelsMoved: string[]; labelsLeft: EngineMoveLeftLabel[] }> {
    if (!latest) return NO_LABELS;
    const labels = await this.deps.repository.findLabels({ projectId, ids: [evaluatorId] });
    return {
      labelsMoved: labels.filter((row) => row.versionId === latest.id).map(({ label }) => label),
      labelsLeft: labels
        .filter((row) => row.versionId !== latest.id)
        .map(({ label, version }) => ({ label, version })),
    };
  }
}

function namesRetiredType({ config }: Evaluator): boolean {
  const type = (config as { evaluatorType?: unknown } | null)?.evaluatorType;
  return typeof type === "string" && isRetiredEvaluatorType(type);
}

const NO_LABELS: { labelsMoved: string[]; labelsLeft: EngineMoveLeftLabel[] } = {
  labelsMoved: [],
  labelsLeft: [],
};

/**
 * An unreadable read retries on its own (failed after a day); a Cloud flag left off waits on a
 * person; an automatic wait settles with its reasons in the report and every pass re-checks it.
 */
function tenantOutcomeOf(report: EngineMoveTenantReport): EngineMoveTenantOutcome {
  const unreadable = report.items.some(
    ({ reason }) => reason !== null && EVALUATOR_ENGINE_MOVE_UNREADABLE_REASONS.has(reason),
  );
  if (unreadable || report.held.some(({ reason }) => reason === "editor_flag_unreadable")) {
    return { status: "migrated", heldReason: "pending", report };
  }
  if (report.held.length > 0) return { status: "migrated", heldReason: "person", report };
  const waiting = report.items.some(
    ({ reason }) => reason !== null && EVALUATOR_ENGINE_MOVE_WAITING_REASONS.has(reason),
  );
  if (waiting) return { status: "migrated", report };
  return { status: "finalized", report };
}

/** The item for an evaluator the move does not write: left, or already on its engine. */
function unwrittenItemOf({
  base,
  target,
}: {
  base: MoveItemBase;
  target: Exclude<MoveTarget, { kind: "write" }>;
}): EvaluatorEngineMoveItem {
  if (target.kind === "left") {
    return { ...base, outcome: "left", reason: target.reason, after: null, ...NO_LABELS };
  }
  const after = {
    evaluatorType: base.before.evaluatorType,
    engineKind: target.engine.kind,
    version: base.before.version,
  };
  return { ...base, outcome: "already_moved", reason: null, after, ...NO_LABELS };
}
