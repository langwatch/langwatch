import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  GatewayGuardrailChangedError,
  GatewayGuardrailEvaluatorInvalidError,
  GatewayGuardrailNotFoundError,
  GatewayGuardrailProjectNotFoundError,
  type ArchiveGatewayGuardrailInput,
  type CreateGatewayGuardrailInput,
  type GatewayAttachedGuardrail,
  type GatewayConfigBundlePersistence,
  type GatewayConfigGuardrailAttachment,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailResource,
  type GatewayStoppedGuardrail,
  type UpdateGatewayGuardrailInput,
  parseVirtualKeyConfig,
  serializeRowForAudit,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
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
import type { GatewayGuardrailEvaluatorService } from "./gateway-guardrail-evaluator.service.ts";
import { GatewayGuardrailPiiPlanService } from "./gateway-guardrail-pii-plan.service.ts";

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
  privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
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
  async findStoppedBy({ evaluator }: { evaluator: Evaluator }): Promise<GatewayStoppedGuardrail[]> {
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
    const stopped = await this.guardrailEvaluators.findStoppedBy({ evaluator, guardrails });
    return stopped.map(({ id, name }) => ({ id, name }));
  }

  list(projectId: string): Promise<GatewayGuardrailResource[]> {
    return this.repository.findAll(projectId);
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

    const guardrails = await this.repository.findBundleEntries(traceProjectId);
    const available = new Set(guardrails.map(({ id }) => id));
    const attachments = guardrailAttachments
      .map(({ direction, guardrailIds }) => ({
        direction,
        guardrailIds: guardrailIds.filter((id) => available.has(id)),
      }))
      .filter(({ guardrailIds }) => guardrailIds.length > 0);
    return { guardrails, attachments };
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
    await this.assertEvaluatorEligible(input.evaluatorId, input.projectId);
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
      if (input.evaluatorId !== undefined && input.evaluatorId !== existing.evaluatorId) {
        await this.assertEvaluatorEligible(input.evaluatorId, input.projectId);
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

  private async assertEvaluatorEligible(evaluatorId: string, projectId: string): Promise<void> {
    const evaluator = await this.evaluators.findById({ id: evaluatorId, projectId });
    if (!evaluator) {
      throw new GatewayGuardrailEvaluatorInvalidError();
    }

    const monitors = await this.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds: [evaluatorId],
    });
    if (monitors.length === 0) {
      throw new GatewayGuardrailEvaluatorInvalidError();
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
