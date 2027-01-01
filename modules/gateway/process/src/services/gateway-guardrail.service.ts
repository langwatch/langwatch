import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type Evaluator,
  type EvaluatorApi,
  PII_DETECTION_EVALUATOR,
} from "@langwatch/evaluator-contract";
import { judgesStreamedChunks } from "@langwatch/evaluator-contract/exact-checks";
import {
  GatewayGuardrailChangedError,
  GatewayGuardrailDirectionInUseError,
  GatewayGuardrailEngineNotAllowedError,
  GatewayGuardrailEvaluatorInvalidError,
  GatewayGuardrailNotFoundError,
  GatewayGuardrailProjectNotFoundError,
  type ArchiveGatewayGuardrailInput,
  type CreateGatewayGuardrailInput,
  type GatewayAttachedGuardrail,
  type GatewayConfigBundlePersistence,
  type GatewayConfigGuardrailAttachment,
  type GatewayGuardrailDirection,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailResource,
  type GatewayStoppedGuardrail,
  type ListedGatewayGuardrail,
  type UpdateGatewayGuardrailInput,
  parseVirtualKeyConfig,
  serializeRowForAudit,
} from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { fromDate, nowInstant } from "@langwatch/time";

import type { GatewayAuditRepository } from "../repositories/gateway-audit.repository.ts";
import type { GatewayChangeEventsRepository } from "../repositories/gateway-change-event.repository.ts";
import type {
  GatewayGuardrailCreateRow,
  GatewayGuardrailRepository,
} from "../repositories/gateway-guardrail.repository.ts";
import type {
  GatewayPersistenceTransaction,
  GatewayTransactionRepository,
} from "../repositories/gateway-transaction.repository.ts";
import type { GatewayVirtualKeyRepository } from "../repositories/gateway-virtual-key.repository.ts";
import { GUARDRAIL_ATTACHED_DIRECTION } from "../rules/gateway-guardrail-variables.rules.ts";
import type { GatewayGuardrailEvaluatorService } from "./gateway-guardrail-evaluator.service.ts";
import { GatewayGuardrailPiiPlanService } from "./gateway-guardrail-pii-plan.service.ts";

const logger = createLogger("langwatch:gateway:guardrails");

export type GatewayGuardrailBundle = Pick<
  GatewayConfigBundlePersistence,
  "guardrails" | "attachments"
>;

type GuardrailDependencies = {
  repository: GatewayGuardrailRepository;
  /** An edit, its announcements and its audit row land together or not at all. */
  transactions: GatewayTransactionRepository;
  evaluators: EvaluatorApi;
  guardrailEvaluators: GatewayGuardrailEvaluatorService;
  monitors: MonitorApi;
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess" | "getPiiCheckTerms">;
  projects: ProjectApi;
  audit: GatewayAuditRepository;
  virtualKeys: Pick<GatewayVirtualKeyRepository, "findUnrevokedInOrganization">;
  changes: Pick<GatewayChangeEventsRepository, "append">;
};

/** Private guardrail catalogue collaborator owned by the singular Gateway service. */
export class GatewayGuardrailService {
  static create(input: GuardrailDependencies): GatewayGuardrailService {
    return new GatewayGuardrailService(input);
  }

  private readonly repository: GatewayGuardrailRepository;
  private readonly transactions: GatewayTransactionRepository;
  private readonly evaluators: EvaluatorApi;
  private readonly guardrailEvaluators: GatewayGuardrailEvaluatorService;
  private readonly monitors: MonitorApi;
  private readonly piiPlan: GatewayGuardrailPiiPlanService;
  private readonly projects: ProjectApi;
  private readonly audit: GatewayAuditRepository;
  private readonly virtualKeys: GuardrailDependencies["virtualKeys"];
  private readonly changes: GuardrailDependencies["changes"];

  private constructor(input: GuardrailDependencies) {
    this.repository = input.repository;
    this.transactions = input.transactions;
    this.evaluators = input.evaluators;
    this.guardrailEvaluators = input.guardrailEvaluators;
    this.monitors = input.monitors;
    this.piiPlan = GatewayGuardrailPiiPlanService.create(input.privacy);
    this.projects = input.projects;
    this.audit = input.audit;
    this.virtualKeys = input.virtualKeys;
    this.changes = input.changes;
  }

  async findAttached({
    evaluatorIds,
  }: {
    evaluatorIds: readonly string[];
  }): Promise<GatewayAttachedGuardrail[]> {
    if (evaluatorIds.length === 0) return [];
    return this.repository.findAttached({ evaluatorIds, now: nowInstant() });
  }

  /** One made on a monitor runs the evaluator at that monitor's label, while it has one enabled. */
  async findStoppedBy({
    evaluator,
    label,
    nothingRuns = false,
  }: {
    evaluator: Evaluator;
    label?: string;
    nothingRuns?: boolean;
  }): Promise<GatewayStoppedGuardrail[]> {
    const { id: evaluatorId, projectId } = evaluator;
    const saved = (await this.repository.findAll(projectId)).filter(
      (guardrail) => guardrail.evaluatorId === evaluatorId,
    );
    const [monitor] = saved.some(({ usesMonitor }) => usesMonitor)
      ? await this.monitors.listEnabledGuardrailMonitors({ projectId, evaluatorIds: [evaluatorId] })
      : [];
    const guardrails = saved.flatMap((guardrail) => {
      if (!guardrail.usesMonitor) return [guardrail];
      const evaluatorLabel = monitor?.evaluatorLabel ?? null;
      return monitor ? [{ ...guardrail, evaluatorLabel, monitor }] : [];
    });
    if (guardrails.length === 0) return [];
    const stopped = await this.guardrailEvaluators.findStoppedBy({
      evaluator,
      label,
      nothingRuns,
      guardrails,
    });
    return stopped.map(({ id, name }) => ({ id, name }));
  }

  async list(projectId: string): Promise<ListedGatewayGuardrail[]> {
    const guardrails = await this.repository.findAll(projectId);
    const detecting = await this.idsDetectingPii({ projectId, guardrails }).catch((error) => {
      // The list is needed also where only what a guardrail detects cannot be read.
      logger.warn({ projectId, error }, "guardrails listed without which ones detect PII");
      return new Set<string>();
    });
    return guardrails.map((row) => ({ ...row, detectsPii: detecting.has(row.id) }));
  }

  /**
   * Asked before a key is written, whichever door it came through: a guardrail that detects
   * personal data is attached only where the plan includes it and its price is accepted. One the
   * key already runs asks nothing.
   */
  async assertMayAttach({
    projectId,
    before,
    after,
  }: {
    projectId: string;
    before: readonly GatewayConfigGuardrailAttachment[];
    after: readonly GatewayConfigGuardrailAttachment[];
  }): Promise<void> {
    const held = new Set(before.flatMap(({ guardrailIds }) => guardrailIds));
    const added = new Set(
      after.flatMap(({ guardrailIds }) => guardrailIds.filter((id) => !held.has(id))),
    );
    if (added.size === 0) return;
    const all = await this.repository.findAll(projectId);
    const guardrails = all.filter(({ id }) => added.has(id));
    const detecting = await this.idsDetectingPii({ projectId, guardrails });
    if (detecting.size > 0) await this.piiPlan.assertIncluded({ projectId });
  }

  /** By the version each runs: its own, or that of the online evaluation it was made on. */
  private async idsDetectingPii(input: {
    projectId: string;
    guardrails: readonly GatewayGuardrailResource[];
  }): Promise<ReadonlySet<string>> {
    const { projectId, guardrails } = input;
    const own = await this.guardrailEvaluators.idsDetectingPii(input);
    const onMonitors = guardrails.filter(({ usesMonitor }) => usesMonitor);
    if (onMonitors.length === 0) return own;
    const monitors = await this.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds: [...new Set(onMonitors.map(({ evaluatorId }) => evaluatorId))],
    });
    const detecting = onMonitors.filter(({ evaluatorId }) => {
      const runs = monitors.find((monitor) => monitor.evaluatorId === evaluatorId);
      return runs?.checkType === PII_DETECTION_EVALUATOR;
    });
    return new Set([...own, ...detecting.map(({ id }) => id)]);
  }

  /** The project's guardrails a key's bundle carries, and its attachments that still name one. */
  async bundleFor({
    traceProjectId,
    guardrailAttachments,
  }: {
    traceProjectId: string | null;
    guardrailAttachments: readonly GatewayConfigGuardrailAttachment[];
  }): Promise<GatewayGuardrailBundle> {
    if (!traceProjectId) return { guardrails: [], attachments: [] };

    const rows = await this.repository.findBundleEntries(traceProjectId);
    const directions = new Map(rows.map(({ id, direction }) => [id, direction]));
    const attachments = guardrailAttachments
      .map(({ direction, guardrailIds }) => ({
        direction,
        guardrailIds: guardrailIds.filter((id) => directions.get(id) === direction),
      }))
      .filter(({ guardrailIds }) => guardrailIds.length > 0);
    const attached = new Set(attachments.flatMap(({ guardrailIds }) => guardrailIds));
    const guardrails = await Promise.all(
      rows.map(async ({ evaluatorLabel, usesMonitor, ...entry }) => ({
        ...entry,
        checksWholeAnswer:
          entry.direction === "stream_chunk" &&
          attached.has(entry.id) &&
          (await this.checksWholeAnswer({
            projectId: traceProjectId,
            evaluatorId: entry.evaluatorId,
            evaluatorLabel,
            usesMonitor,
          })),
      })),
    );
    return { guardrails, attachments };
  }

  /** Whether a guardrail on streamed chunks is too slow for one, so it checks the whole answer. */
  private async checksWholeAnswer({
    projectId,
    evaluatorId,
    evaluatorLabel,
    usesMonitor,
  }: { projectId: string } & Pick<
    GatewayGuardrailResource,
    "evaluatorId" | "evaluatorLabel" | "usesMonitor"
  >): Promise<boolean> {
    if (!usesMonitor) {
      return this.guardrailEvaluators.checksWholeAnswer({
        projectId,
        evaluatorId,
        label: evaluatorLabel,
      });
    }
    const [monitor] = await this.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds: [evaluatorId],
    });
    return monitor !== undefined && !monitorJudgesChunks(monitor);
  }

  findById(input: { id: string; projectId: string }): Promise<GatewayGuardrailResource | null> {
    return this.repository.findById(input);
  }

  listEvaluators(projectId: string): Promise<GatewayGuardrailEvaluator[]> {
    return this.guardrailEvaluators.list(projectId);
  }

  getEvaluator(input: {
    projectId: string;
    evaluatorId: string;
    label: string | null;
  }): Promise<GatewayGuardrailEvaluator> {
    return this.guardrailEvaluators.getAt(input);
  }

  async create(input: CreateGatewayGuardrailInput): Promise<GatewayGuardrailResource> {
    const row = await this.repository.create(await this.writeOf(input));
    await this.audit.append({
      organizationId: await this.organizationIdFor(input.projectId),
      projectId: input.projectId,
      actorUserId: input.actorUserId,
      action: "gateway.guardrail.created",
      targetKind: "guardrail",
      targetId: row.id,
      after: serializeRowForAudit(row),
    });

    return row;
  }

  async update(input: UpdateGatewayGuardrailInput): Promise<GatewayGuardrailResource> {
    const existing = await this.repository.findById({
      id: input.id,
      projectId: input.projectId,
    });
    if (!existing) {
      throw new GatewayGuardrailNotFoundError();
    }
    if (input.seenUpdatedAt && input.seenUpdatedAt.getTime() !== existing.updatedAt.getTime()) {
      throw new GatewayGuardrailChangedError();
    }

    const change = await this.changeOf({ input, existing });
    const organizationId = await this.organizationIdFor(input.projectId);
    const { id, projectId, actorUserId } = input;
    return this.transactions.run(async (transaction) => {
      if (input.direction !== undefined && input.direction !== existing.direction) {
        await this.assertNoKeyRunsIt({ organizationId, guardrail: existing, transaction });
      }
      const readAt = fromDate(existing.updatedAt);
      const row = await this.repository.update({ ...change, readAt }, transaction);
      await this.announceTo({ organizationId, projectId, id, transaction });
      await this.audit.append(
        {
          organizationId,
          projectId,
          actorUserId,
          action: "gateway.guardrail.updated",
          targetKind: "guardrail",
          targetId: id,
          before: serializeRowForAudit(existing),
          after: serializeRowForAudit(row),
        },
        transaction,
      );
      return row;
    });
  }

  async archive(input: ArchiveGatewayGuardrailInput): Promise<void> {
    const existing = await this.repository.findById({
      id: input.id,
      projectId: input.projectId,
    });
    if (!existing) {
      throw new GatewayGuardrailNotFoundError();
    }

    const organizationId = await this.organizationIdFor(input.projectId);
    const { id, projectId, actorUserId } = input;
    await this.transactions.run(async (transaction) => {
      await this.repository.archive(input, transaction);
      await this.announceTo({ organizationId, projectId, id, transaction });
      await this.audit.append(
        {
          organizationId,
          projectId,
          actorUserId,
          action: "gateway.guardrail.archived",
          targetKind: "guardrail",
          targetId: id,
          before: serializeRowForAudit(existing),
        },
        transaction,
      );
    });
  }

  /** A key attaches a guardrail at one point of the call, so it would not run at another. */
  private async assertNoKeyRunsIt({
    organizationId,
    guardrail,
    transaction,
  }: {
    organizationId: string;
    guardrail: GatewayGuardrailResource;
    transaction: GatewayPersistenceTransaction;
  }): Promise<void> {
    const keys = await this.virtualKeys.findUnrevokedInOrganization(organizationId, transaction);
    const runIt = keys.filter(({ traceProjectId, config }) => {
      if (traceProjectId !== guardrail.projectId) return false;
      return parseVirtualKeyConfig(config).guardrailAttachments.some(
        ({ direction, guardrailIds }) =>
          GUARDRAIL_ATTACHED_DIRECTION[direction] === guardrail.direction &&
          guardrailIds.includes(guardrail.id),
      );
    });
    if (runIt.length > 0) {
      throw new GatewayGuardrailDirectionInUseError(runIt.map(({ name }) => name));
    }
  }

  /** Wakes the gateways holding a key that runs this guardrail, so they read its config again. */
  private async announceTo({
    organizationId,
    projectId,
    id,
    transaction,
  }: {
    organizationId: string;
    projectId: string;
    id: string;
    transaction: GatewayPersistenceTransaction;
  }): Promise<void> {
    const keys = await this.virtualKeys.findUnrevokedInOrganization(organizationId, transaction);
    for (const key of keys) {
      if (key.traceProjectId !== projectId) continue;
      const { guardrailAttachments } = parseVirtualKeyConfig(key.config);
      if (!guardrailAttachments.some(({ guardrailIds }) => guardrailIds.includes(id))) continue;
      await this.changes.append(
        { organizationId, kind: "VK_CONFIG_UPDATED", virtualKeyId: key.id },
        transaction,
      );
    }
  }

  /** With the editor on, a guardrail names its evaluator; before it, a monitor does. */
  private async writeOf(input: CreateGatewayGuardrailInput): Promise<GatewayGuardrailCreateRow> {
    if (await this.guardrailEvaluators.namesEvaluatorItself(input.projectId)) {
      const evaluatorLabel = input.evaluatorLabel ?? null;
      const { variables, detectsPii } = await this.guardrailEvaluators.checkedChoice({
        projectId: input.projectId,
        evaluatorId: input.evaluatorId,
        label: evaluatorLabel,
        direction: input.direction,
        variables: input.variables,
      });
      if (detectsPii) await this.piiPlan.assertIncluded(input);
      return { ...input, evaluatorLabel, variables, usesMonitor: false };
    }
    await this.assertEvaluatorEligible(input);
    return { ...input, evaluatorLabel: null, variables: null, usesMonitor: true };
  }

  /** What names the evaluator is fixed when the guardrail is made; an edit never moves it. */
  private async changeOf({
    input,
    existing,
  }: {
    input: UpdateGatewayGuardrailInput;
    existing: GatewayGuardrailResource;
  }): Promise<UpdateGatewayGuardrailInput> {
    if (existing.usesMonitor) {
      const { projectId } = input;
      const evaluatorId = input.evaluatorId ?? existing.evaluatorId;
      const direction = input.direction ?? existing.direction;
      if (evaluatorId !== existing.evaluatorId || direction !== existing.direction) {
        await this.assertEvaluatorEligible({ projectId, evaluatorId, direction });
      }
      return { ...input, evaluatorLabel: undefined, variables: undefined };
    }

    const { evaluatorLabel, variables, direction } = input;
    const choice = [input.evaluatorId, evaluatorLabel, variables, direction];
    if (choice.every((part) => part === undefined)) return input;

    const evaluatorId = input.evaluatorId ?? existing.evaluatorId;
    const label = evaluatorLabel === undefined ? existing.evaluatorLabel : evaluatorLabel;
    const isSameEvaluator = evaluatorId === existing.evaluatorId;
    const checked = await this.guardrailEvaluators.checkedChoice({
      projectId: input.projectId,
      evaluatorId,
      label,
      direction: direction ?? existing.direction,
      variables: variables ?? (isSameEvaluator ? (existing.variables ?? undefined) : undefined),
    });
    const isSameVersion = isSameEvaluator && label === existing.evaluatorLabel;
    const startsPii =
      checked.detectsPii && !isSameVersion && !(await this.guardrailEvaluators.runsPii(existing));
    if (startsPii) await this.piiPlan.assertIncluded(input);
    return { ...input, variables: checked.variables };
  }

  private async assertEvaluatorEligible({
    projectId,
    evaluatorId,
    direction,
  }: {
    projectId: string;
    evaluatorId: string;
    direction: GatewayGuardrailDirection;
  }): Promise<void> {
    const evaluator = await this.evaluators.findById({ id: evaluatorId, projectId });
    if (!evaluator) {
      throw new GatewayGuardrailEvaluatorInvalidError();
    }

    const monitors = await this.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds: [evaluatorId],
    });
    const [monitor] = monitors;
    if (!monitor) {
      throw new GatewayGuardrailEvaluatorInvalidError();
    }
    if (direction === "STREAM_CHUNK" && !monitorJudgesChunks(monitor)) {
      throw new GatewayGuardrailEngineNotAllowedError("no_stream_chunks");
    }
  }

  private async organizationIdFor(projectId: string): Promise<string> {
    const project = await this.projects.findWithTeam(projectId);
    if (!project) {
      throw new GatewayGuardrailProjectNotFoundError();
    }

    return project.team.organizationId;
  }
}

/** Whether what the monitor runs judges a chunk of a streamed answer, by its type and settings. */
const monitorJudgesChunks = ({ checkType, parameters }: EnabledGuardrailMonitor): boolean =>
  judgesStreamedChunks({ evaluatorType: checkType, settings: parameters });
