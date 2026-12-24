import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  GatewayGuardrailEvaluatorInvalidError,
  GatewayGuardrailNotFoundError,
  GatewayGuardrailProjectNotFoundError,
  type ArchiveGatewayGuardrailInput,
  type CreateGatewayGuardrailInput,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailResource,
  type GatewayGuardrailBundleEntry,
  type UpdateGatewayGuardrailInput,
  serializeRowForAudit,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { GatewayAuditRepository } from "../repositories/gateway-audit.repository.ts";
import type {
  GatewayGuardrailCreateRow,
  GatewayGuardrailRepository,
} from "../repositories/gateway-guardrail.repository.ts";
import type { GatewayGuardrailEvaluatorService } from "./gateway-guardrail-evaluator.service.ts";

/** Private guardrail catalogue collaborator owned by the singular Gateway service. */
export class GatewayGuardrailService {
  static create(input: {
    repository: GatewayGuardrailRepository;
    evaluators: EvaluatorApi;
    guardrailEvaluators: GatewayGuardrailEvaluatorService;
    monitors: MonitorApi;
    projects: ProjectApi;
    audit: GatewayAuditRepository;
  }): GatewayGuardrailService {
    return new GatewayGuardrailService({
      repository: input.repository,
      evaluators: input.evaluators,
      guardrailEvaluators: input.guardrailEvaluators,
      monitors: input.monitors,
      projects: input.projects,
      audit: input.audit,
    });
  }

  private readonly repository: GatewayGuardrailRepository;
  private readonly evaluators: EvaluatorApi;
  private readonly guardrailEvaluators: GatewayGuardrailEvaluatorService;
  private readonly monitors: MonitorApi;
  private readonly projects: ProjectApi;
  private readonly audit: GatewayAuditRepository;

  private constructor({
    repository,
    evaluators,
    guardrailEvaluators,
    monitors,
    projects,
    audit,
  }: {
    repository: GatewayGuardrailRepository;
    evaluators: EvaluatorApi;
    guardrailEvaluators: GatewayGuardrailEvaluatorService;
    monitors: MonitorApi;
    projects: ProjectApi;
    audit: GatewayAuditRepository;
  }) {
    this.repository = repository;
    this.evaluators = evaluators;
    this.guardrailEvaluators = guardrailEvaluators;
    this.monitors = monitors;
    this.projects = projects;
    this.audit = audit;
  }

  list(projectId: string): Promise<GatewayGuardrailResource[]> {
    return this.repository.findAll(projectId);
  }

  listBundleEntries(projectId: string): Promise<GatewayGuardrailBundleEntry[]> {
    return this.repository.findBundleEntries(projectId);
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

    const row = await this.repository.update(await this.changeOf({ input, existing }));
    await this.audit.append({
      organizationId: await this.organizationIdFor(input.projectId),
      projectId: input.projectId,
      actorUserId: input.actorUserId,
      action: "gateway.guardrail.updated",
      targetKind: "guardrail",
      targetId: row.id,
      before: serializeRowForAudit(existing),
      after: serializeRowForAudit(row),
    });

    return row;
  }

  async archive(input: ArchiveGatewayGuardrailInput): Promise<void> {
    const existing = await this.repository.findById({
      id: input.id,
      projectId: input.projectId,
    });
    if (!existing) {
      throw new GatewayGuardrailNotFoundError();
    }

    await this.repository.archive(input);
    await this.audit.append({
      organizationId: await this.organizationIdFor(input.projectId),
      projectId: input.projectId,
      actorUserId: input.actorUserId,
      action: "gateway.guardrail.archived",
      targetKind: "guardrail",
      targetId: existing.id,
      before: serializeRowForAudit(existing),
    });
  }

  /** With the editor on, a guardrail names its evaluator; before it, a monitor does. */
  private async writeOf(input: CreateGatewayGuardrailInput): Promise<GatewayGuardrailCreateRow> {
    if (await this.guardrailEvaluators.namesEvaluatorItself(input.projectId)) {
      const evaluatorLabel = input.evaluatorLabel ?? null;
      const variables = await this.guardrailEvaluators.variablesFor({
        projectId: input.projectId,
        evaluatorId: input.evaluatorId,
        label: evaluatorLabel,
        direction: input.direction,
        variables: input.variables,
      });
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

    const { evaluatorId, evaluatorLabel, variables, direction } = input;
    if ([evaluatorId, evaluatorLabel, variables, direction].every((part) => part === undefined)) {
      return input;
    }
    const isSameEvaluator = evaluatorId === undefined || evaluatorId === existing.evaluatorId;
    return {
      ...input,
      variables: await this.guardrailEvaluators.variablesFor({
        projectId: input.projectId,
        evaluatorId: evaluatorId ?? existing.evaluatorId,
        label: evaluatorLabel === undefined ? existing.evaluatorLabel : evaluatorLabel,
        direction: direction ?? existing.direction,
        variables: variables ?? (isSameEvaluator ? (existing.variables ?? undefined) : undefined),
      }),
    };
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
