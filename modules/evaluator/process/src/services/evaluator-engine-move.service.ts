import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import {
  readEvaluatorEngine,
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorEngine,
  type EvaluatorEngineMoveInput,
  type EvaluatorEngineMoveItem,
  type EvaluatorEngineMoveLeftReason,
  type EvaluatorEngineMoveReport,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  isDecisionModelId,
  LANGWATCH_DECISION_MODEL_ID,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { fromDate } from "@langwatch/time";

import type {
  EngineMoveLeftLabel,
  EvaluatorRepository,
  EvaluatorVersionRecord,
} from "../repositories/evaluator.repository.ts";
import type { UpgradeHistoryRepository } from "../repositories/upgrade-history.repository.ts";
import {
  engineMoveCommitMessageOf,
  engineMovePlanOf,
  LINGUA_MOVED_ENGINE,
  linguaMovedConfigOf,
  linguaMoveAllowedOf,
  linguaQuestionOf,
  rollbackReleaseOf,
  sameStoredEngine,
  type RollbackRelease,
} from "../rules/evaluator-engine-move.rules.ts";
import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "./evaluator-engine.service.ts";

/** A write that found the row changed reads it again, this many times at most. */
const STALE_ATTEMPTS = 3;

type Deps = Readonly<{
  repository: Pick<
    EvaluatorRepository,
    "findAll" | "findById" | "findVersion" | "findLabels" | "appendEngineMove"
  >;
  /** The releases the install's upgrade ledger recorded, which name its rollback target. */
  upgradeHistory: Pick<UpgradeHistoryRepository, "findSucceededReleases">;
  modelProviders: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  /** Whether the project may run the PII evaluator on the PII model, as the evaluation asks. */
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
  /** Whether LangWatch Instant's classifier is set up on this install. */
  instantJudge: Pick<InstantEvalJudgeApi, "isClassifierConfigured">;
  /** The hosted product: a project waits for its editor flag there; self-hosted moves anyway. */
  isSaas: boolean;
  /** The oldest release this image upgrades from: the rollback target when the ledger is silent. */
  oldestSupportedRelease: () => string;
}>;

/** Left reasons a later run may clear (a licence, a model, an upgrade): the tenant stays open. */
const WAITING_REASONS: ReadonlySet<EvaluatorEngineMoveLeftReason> = new Set([
  "pii_model_unavailable",
  "instant_unavailable",
  "previous_release_cannot_read",
]);

/** What one project's move reads at most once, and whether a read failed and may pass later. */
type ProjectReads = {
  decisionPick: () => Promise<DecisionPick>;
  piiAccess: () => Promise<PiiEvaluationAccess["kind"]>;
  linguaAllowed: () => Promise<boolean>;
  transient: boolean;
};

/** A project the organization pass did not move, as the monitor move reports it too. */
export type EngineMoveHeldProject = {
  projectId: string;
  reason: "editor_flag_off" | "editor_flag_unreadable";
};

/** One organization pass's outcome, in the shape a tenant step returns. */
export type EngineMoveTenantOutcome =
  | { status: "finalized"; report: EngineMoveTenantReport }
  | { status: "migrated"; heldReason: "person" | "pending"; report: EngineMoveTenantReport };
export type EngineMoveTenantReport = EvaluatorEngineMoveReport & {
  held: EngineMoveHeldProject[];
  aborted?: true;
};

/** The decision model a moved language check asks, and whether it is LangWatch's own. */
type DecisionPick = { model: string; onLangWatch: boolean } | null;

/** The version a move writes: its config, its engine and its history line. */
type MoveTarget =
  | {
      kind: "write";
      evaluatorType: string;
      config: EvaluatorConfig;
      engine: EvaluatorEngine;
      commitMessage: string;
    }
  | { kind: "already_moved"; engine: EvaluatorEngine }
  | { kind: "left"; reason: EvaluatorEngineMoveLeftReason };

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
    return new EvaluatorEngineMoveService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  async moveToEngines(input: EvaluatorEngineMoveInput): Promise<EvaluatorEngineMoveReport> {
    const { items } = await this.#moveProject(input);
    return { items };
  }

  async #moveProject({
    projectId,
    evaluatorIds,
    dryRun,
  }: EvaluatorEngineMoveInput): Promise<{ items: EvaluatorEngineMoveItem[]; transient: boolean }> {
    const wanted = evaluatorIds ? new Set(evaluatorIds) : null;
    const evaluators = (await this.deps.repository.findAll({ projectId }))
      .filter((evaluator) => !wanted || wanted.has(evaluator.id))
      .toSorted((a, b) => a.id.localeCompare(b.id));
    const reads = this.#projectReads(projectId);
    const items: EvaluatorEngineMoveItem[] = [];
    for (const evaluator of evaluators) {
      const item = await this.#moveOne({ evaluator, dryRun, reads });
      if (item) items.push(item);
    }
    return { items, transient: reads.transient };
  }

  /** Each read once per project, on first use: most projects need none of them. */
  #projectReads(projectId: string): ProjectReads {
    let pick: Promise<DecisionPick> | undefined;
    let access: Promise<PiiEvaluationAccess["kind"]> | undefined;
    let lingua: Promise<boolean> | undefined;
    const reads: ProjectReads = {
      decisionPick: () => (pick ??= this.#decisionPick(projectId)),
      piiAccess: () =>
        (access ??= this.deps.privacy
          .getPiiEvaluationAccess({ projectId })
          .then(({ kind }) => kind)
          .catch(() => "unknown" as const)
          .then((kind) => {
            if (kind === "unknown") reads.transient = true;
            return kind;
          })),
      linguaAllowed: () => (lingua ??= this.#linguaMoveAllowed()),
      transient: false,
    };
    return reads;
  }

  /** One organization: every project moved, or held on Cloud while its editor flag is off. */
  async migrateOrganization({
    tenantId: organizationId,
    signal,
  }: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<EngineMoveTenantOutcome> {
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    const report: EngineMoveTenantReport = { items: [], held: [] };
    let transient = false;
    for (const projectId of projectIds.toSorted()) {
      if (signal?.aborted) {
        return { status: "migrated", heldReason: "pending", report: { ...report, aborted: true } };
      }
      const gate = await this.#editorGate({ projectId, organizationId });
      if (gate.kind === "held") {
        report.held.push({ projectId, reason: gate.reason });
        continue;
      }
      const moved = await this.#moveProject({ projectId, dryRun: false });
      report.items.push(...moved.items);
      transient ||= moved.transient;
    }
    return tenantOutcomeOf({ report, transient });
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
    dryRun,
    reads,
  }: {
    evaluator: Evaluator;
    dryRun: boolean;
    reads: ProjectReads;
  }): Promise<EvaluatorEngineMoveItem | null> {
    let evaluator = read;
    for (let attempt = 1; attempt <= STALE_ATTEMPTS; attempt += 1) {
      const result = await this.#attempt({ evaluator, dryRun, reads });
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
  }: {
    evaluator: Evaluator;
    dryRun: boolean;
    reads: ProjectReads;
  }): Promise<MoveAttempt> {
    const plan = engineMovePlanOf({ type: evaluator.type, config: evaluator.config });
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
    const target = await this.#targetOf({ evaluator, plan, latest, reads });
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

  async #targetOf({
    evaluator,
    plan,
    latest,
    reads,
  }: {
    evaluator: Evaluator;
    plan: Exclude<ReturnType<typeof engineMovePlanOf>, { kind: "not_candidate" }>;
    latest: EvaluatorVersionRecord | undefined;
    reads: ProjectReads;
  }): Promise<MoveTarget> {
    if (plan.kind === "left") return { kind: "left", reason: plan.reason };
    if (plan.kind === "lingua") {
      if (!(await reads.linguaAllowed())) {
        return { kind: "left", reason: "previous_release_cannot_read" };
      }
      const question = linguaQuestionOf(evaluator.config);
      if (question.kind === "no_question") return { kind: "left", reason: "no_move_defined" };
      const picked = await reads.decisionPick();
      if (!picked) return { kind: "left", reason: "instant_unavailable" };
      return {
        kind: "write",
        evaluatorType: "langevals/llm_boolean",
        config: linguaMovedConfigOf({ model: picked.model, prompt: question.prompt }),
        engine: LINGUA_MOVED_ENGINE,
        commitMessage: engineMoveCommitMessageOf({
          kind: "lingua",
          onLangWatch: picked.onLangWatch,
          prompt: question.prompt,
        }),
      };
    }
    const reading = readEvaluatorEngine({
      type: evaluator.type,
      config: evaluator.config,
      engine: evaluator.engine,
      isDecisionModel: isDecisionModelId,
    });
    // A catalogue type always derives an engine; this guards a catalogue that lost the type.
    if (reading.kind !== "engine") return { kind: "left", reason: "no_move_defined" };
    const { engine } = reading;
    const done =
      latest !== undefined &&
      sameStoredEngine(latest.engine, engine) &&
      sameStoredEngine(evaluator.engine, engine);
    if (done) return { kind: "already_moved", engine };
    if (plan.kind === "pii" && (await reads.piiAccess()) !== "available") {
      return { kind: "left", reason: "pii_model_unavailable" };
    }
    return {
      kind: "write",
      evaluatorType: plan.evaluatorType,
      config: (evaluator.config ?? {}) as EvaluatorConfig,
      engine,
      commitMessage: engineMoveCommitMessageOf(
        plan.kind === "pii" ? { kind: "pii" } : { kind: "judge", engine },
      ),
    };
  }

  /** Cloud always moves; self-hosted only when its rollback target reads the moved model id. */
  async #linguaMoveAllowed(): Promise<boolean> {
    if (this.deps.isSaas) return true;
    const ledger = await this.#ledgerRollbackRelease();
    const rollbackRelease = ledger.kind === "recorded" ? ledger.release : this.#oldestSupported();
    return linguaMoveAllowedOf({ isSaas: false, rollbackRelease });
  }

  /** The release the ledger says this install upgraded from; an unreadable ledger says none. */
  async #ledgerRollbackRelease(): Promise<RollbackRelease> {
    try {
      return rollbackReleaseOf(await this.deps.upgradeHistory.findSucceededReleases());
    } catch {
      return { kind: "no_runs" };
    }
  }

  /** An unreadable baseline counts as the oldest release, which never moves language detection. */
  #oldestSupported(): string {
    try {
      return this.deps.oldestSupportedRelease();
    } catch {
      return "0.0.0";
    }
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

  /**
   * The project's Instant Evals model: its own decision model when that resolves, else LangWatch
   * Instant's id (never the judge router's) when its classifier is set up on this install. None
   * when it lists no decision model, its own one cannot run, or LangWatch Instant does not run.
   */
  async #decisionPick(projectId: string): Promise<DecisionPick> {
    const listed = await this.deps.modelProviders.listDecisionModelsForProject({ projectId });
    if (listed.length === 0) return null;
    const resolution = await this.deps.modelProviders.resolveDecisionModel({ projectId });
    if (resolution.kind === "own_unavailable") return null;
    if (resolution.kind === "own") return { model: resolution.model, onLangWatch: false };
    const configured = await this.deps.instantJudge.isClassifierConfigured().catch(() => false);
    if (!configured) return null;
    return { model: LANGWATCH_DECISION_MODEL_ID, onLangWatch: true };
  }
}

const NO_LABELS: { labelsMoved: string[]; labelsLeft: EngineMoveLeftLabel[] } = {
  labelsMoved: [],
  labelsLeft: [],
};

/** An unreadable read retries on its own (failed after a day); the rest wait on a person. */
function tenantOutcomeOf({
  report,
  transient,
}: {
  report: EngineMoveTenantReport;
  transient: boolean;
}): EngineMoveTenantOutcome {
  if (transient || report.held.some(({ reason }) => reason === "editor_flag_unreadable")) {
    return { status: "migrated", heldReason: "pending", report };
  }
  const waiting = report.items.some(({ reason }) => reason !== null && WAITING_REASONS.has(reason));
  if (report.held.length > 0 || waiting) {
    return { status: "migrated", heldReason: "person", report };
  }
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
