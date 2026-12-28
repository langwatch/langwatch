import type { Evaluator } from "@langwatch/evaluator-contract";
import {
  gatewayBudgetCheckInputSchema,
  createGatewayBudgetInputSchema,
  resetGatewayBudgetInputSchema,
  updateGatewayBudgetInputSchema,
  type GatewayAttachedGuardrail,
  type GatewayBudgetCheckInput,
  type GatewayBudgetCheckResult,
  type GatewayBudgetDetail,
  type GatewayBudgetHealth,
  type GatewayBudgetPageInput,
  type GatewayBudgetResource,
  type GatewayBudgetResolutionTarget,
  type GatewayBudgetScopeTarget,
  type GatewayBudgetScopeReachInput,
  type GatewayBudgetScopeReachResult,
  type GatewayBudgetWithSeats,
  type ArchiveGatewayCacheRuleInput,
  type ArchiveGatewayGuardrailInput,
  type CreateGatewayCacheRuleInput,
  type CreateGatewayGuardrailInput,
  type GatewayCacheRuleCursor,
  type GatewayCacheRuleResource,
  type GatewayConfigBundlePersistence,
  type GatewayConfigGuardrailAttachment,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailResource,
  type ListedGatewayGuardrail,
  type GatewayResolvedBudget,
  type GatewayStoppedGuardrail,
  type ResetGatewayBudgetInput,
  type UpdateGatewayCacheRuleInput,
  type UpdateGatewayGuardrailInput,
} from "@langwatch/gateway-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";

import { GatewayBudgetScopeCheckService } from "../features/budget/services/gateway-budget-scope-check.service.ts";
import { GatewayBudgetScopeReadService } from "../features/budget/services/gateway-budget-scope-read.service.ts";
import {
  type GatewayBudgetRepository,
  type ArchiveBudgetInput,
  type BucketBoundaryRow,
  type BudgetCheckInput,
  type BudgetCheckResult,
  type BudgetListWithHealth,
  type BudgetPageWithHealth,
  type CreateBudgetInput,
  type UpdateBudgetInput,
} from "../repositories/gateway-budget.repository.ts";
import type { GatewayCacheRuleService } from "./gateway-cache-rule.service.ts";
import type {
  GatewayGuardrailBundle,
  GatewayGuardrailService,
} from "./gateway-guardrail.service.ts";

export type { GatewayBudgetScopeReachInput } from "@langwatch/gateway-contract";

/** The organization facts the budget lifecycle reads: groups, and who holds a membership. */
export type GatewayBudgetOrganizations = Pick<
  OrganizationApi,
  "getGroup" | "getMember" | "listGroupIdsForMember"
>;

/** The singular process-owned Gateway service for the full budget lifecycle. */
export class GatewayService {
  private readonly repository: GatewayBudgetRepository;
  private readonly projects: ProjectApi;
  private readonly organizations: GatewayBudgetOrganizations;
  private readonly cacheRules: GatewayCacheRuleService;
  private readonly guardrails: GatewayGuardrailService;
  private readonly scopes: GatewayBudgetScopeReadService;
  private readonly scopeCheck: GatewayBudgetScopeCheckService;

  private constructor({
    repository,
    projects,
    organizations,
    cacheRules,
    guardrails,
  }: {
    repository: GatewayBudgetRepository;
    projects: ProjectApi;
    organizations: GatewayBudgetOrganizations;
    cacheRules: GatewayCacheRuleService;
    guardrails: GatewayGuardrailService;
  }) {
    this.repository = repository;
    this.projects = projects;
    this.organizations = organizations;
    this.cacheRules = cacheRules;
    this.guardrails = guardrails;
    this.scopes = GatewayBudgetScopeReadService.create({ repository, projects, organizations });
    this.scopeCheck = GatewayBudgetScopeCheckService.create({
      repository,
      projects,
      organizations,
      scopes: this.scopes,
    });
  }

  static create(input: {
    repository: GatewayBudgetRepository;
    projects: ProjectApi;
    organizations: GatewayBudgetOrganizations;
    cacheRules: GatewayCacheRuleService;
    guardrails: GatewayGuardrailService;
  }): GatewayService {
    return new GatewayService({
      repository: input.repository,
      projects: input.projects,
      organizations: input.organizations,
      cacheRules: input.cacheRules,
      guardrails: input.guardrails,
    });
  }

  async checkBudget(input: GatewayBudgetCheckInput): Promise<GatewayBudgetCheckResult> {
    const parsed = gatewayBudgetCheckInputSchema.parse(input);
    const tenantIds = await this.listSpendTenantIds(parsed.organizationId);
    const memberGroupIds = await this.scopes.memberGroupIds(parsed);

    return this.repository.check({ ...parsed, tenantIds, memberGroupIds });
  }

  /** Compatibility name retained while callers migrate to checkBudget. */
  async check(input: BudgetCheckInput): Promise<BudgetCheckResult> {
    const tenantIds = await this.listSpendTenantIds(input.organizationId);
    const memberGroupIds = await this.scopes.memberGroupIds(input);

    return this.repository.check({ ...input, tenantIds, memberGroupIds });
  }

  async list(organizationId: string): Promise<GatewayBudgetWithSeats[]> {
    const tenantIds = await this.listSpendTenantIds(organizationId);

    return this.repository.findAll({ organizationId, tenantIds });
  }

  async listForProject(projectId: string): Promise<GatewayBudgetWithSeats[]> {
    const project = await this.projects.findWithTeam(projectId);
    if (!project) {
      return [];
    }

    const tenantIds = await this.listSpendTenantIds(project.team.organizationId);

    return this.repository.findForProject({
      organizationId: project.team.organizationId,
      teamId: project.teamId,
      projectId: project.id,
      tenantIds,
    });
  }

  async listWithHealth(organizationId: string): Promise<BudgetListWithHealth> {
    const tenantIds = await this.listSpendTenantIds(organizationId);
    const result = await this.repository.findWithHealth({ organizationId, tenantIds });

    return this.scopes.withScopeReach(result, organizationId);
  }

  async listPageWithHealth(input: GatewayBudgetPageInput): Promise<BudgetPageWithHealth> {
    const tenantIds = await this.listSpendTenantIds(input.organizationId);
    const result = await this.repository.findPageWithHealth({ ...input, tenantIds });

    return this.scopes.withScopeReach(result, input.organizationId);
  }

  async listForProjectWithHealth(projectId: string): Promise<BudgetListWithHealth> {
    const project = await this.projects.findWithTeam(projectId);
    if (!project) {
      return {
        budgets: [],
        spendAvailable: true,
        readAt: nowInstant(),
        scopeReach: new Map(),
      };
    }

    const tenantIds = await this.listSpendTenantIds(project.team.organizationId);
    const result = await this.repository.findForProjectWithHealth({
      organizationId: project.team.organizationId,
      teamId: project.teamId,
      projectId: project.id,
      tenantIds,
    });

    return this.scopes.withScopeReach(result, project.team.organizationId);
  }

  async findById({
    id,
    organizationId,
  }: {
    id: string;
    organizationId: string;
  }): Promise<GatewayBudgetWithSeats | null> {
    const tenantIds = await this.listSpendTenantIds(organizationId);

    return this.repository.findById({ id, organizationId, tenantIds });
  }

  async findHealthById({
    id,
    organizationId,
  }: {
    id: string;
    organizationId: string;
  }): Promise<GatewayBudgetHealth | null> {
    const tenantIds = await this.listSpendTenantIds(organizationId);
    const result = await this.repository.findHealthById({
      id,
      organizationId,
      tenantIds,
    });
    if (!result) {
      return null;
    }

    const scopeReach = await this.scopeReach({
      organizationId,
      scope: { scopeType: result.budget.scopeType, scopeId: result.budget.scopeId },
    });

    return { ...result, unreachableByAnyKey: !scopeReach.reachable };
  }

  async findDetailById({
    id,
    organizationId,
  }: {
    id: string;
    organizationId: string;
  }): Promise<GatewayBudgetDetail | null> {
    const tenantIds = await this.listSpendTenantIds(organizationId);
    const detail = await this.repository.findDetailById({ id, organizationId, tenantIds });
    if (!detail) {
      return null;
    }

    const targets = await this.resolveScopeTargets([detail.budget], organizationId);
    const target = targets.get(`${detail.budget.scopeType}:${detail.budget.scopeId}`);

    return target ? { ...detail, scopeTarget: target } : detail;
  }

  scopeReach(input: GatewayBudgetScopeReachInput): Promise<GatewayBudgetScopeReachResult> {
    return this.scopes.scopeReach(input);
  }

  listKeyIdsInScope(input: GatewayBudgetScopeReachInput): Promise<string[]> {
    return this.scopes.listKeyIdsInScope(input);
  }

  async create(input: CreateBudgetInput): Promise<GatewayBudgetResource> {
    const parsed = createGatewayBudgetInputSchema.parse(input);
    await this.scopeCheck.assertScopeAllowed(parsed);

    return this.repository.create(parsed);
  }

  update(input: UpdateBudgetInput): Promise<GatewayBudgetResource> {
    return this.repository.update(updateGatewayBudgetInputSchema.parse(input) as UpdateBudgetInput);
  }

  archive(input: ArchiveBudgetInput): Promise<GatewayBudgetResource> {
    return this.repository.archive(input);
  }

  reset(input: ResetGatewayBudgetInput): Promise<GatewayBudgetResource> {
    return this.repository.reset(resetGatewayBudgetInputSchema.parse(input));
  }

  async resolveApplicableBudgets(
    input: GatewayBudgetResolutionTarget,
  ): Promise<GatewayResolvedBudget[]> {
    const memberGroupIds = await this.scopes.memberGroupIds(input);

    return this.repository.resolveApplicableBudgets({ ...input, memberGroupIds });
  }

  /** When each of these budgets' buckets last rolled over, for a boundary-aware spend read. */
  findBucketBoundaries(input: {
    organizationId: string;
    budgetIds: string[];
  }): Promise<BucketBoundaryRow[]> {
    return this.repository.findBucketBoundaries(input);
  }

  resolveScopeTargets(
    budgets: { scopeType: string; scopeId: string }[],
    organizationId: string | null,
  ): Promise<Map<string, GatewayBudgetScopeTarget>> {
    return this.scopes.resolveScopeTargets(budgets, organizationId);
  }

  listSpendTenantIds(organizationId: string): Promise<string[]> {
    return this.projects.listIdsByOrganization({ organizationId });
  }

  cacheRuleList(organizationId: string): Promise<GatewayCacheRuleResource[]> {
    return this.cacheRules.list(organizationId);
  }

  cacheRuleListPage(input: {
    organizationId: string;
    limit: number;
    cursor: GatewayCacheRuleCursor | null;
  }): Promise<GatewayCacheRuleResource[]> {
    return this.cacheRules.listPage(input);
  }

  findCacheRule(input: {
    id: string;
    organizationId: string;
  }): Promise<GatewayCacheRuleResource | null> {
    return this.cacheRules.findById(input);
  }

  cacheRuleCreate(input: CreateGatewayCacheRuleInput): Promise<GatewayCacheRuleResource> {
    return this.cacheRules.create(input);
  }

  cacheRuleUpdate(input: UpdateGatewayCacheRuleInput): Promise<GatewayCacheRuleResource> {
    return this.cacheRules.update(input);
  }

  cacheRuleArchive(input: ArchiveGatewayCacheRuleInput): Promise<GatewayCacheRuleResource> {
    return this.cacheRules.archive(input);
  }

  findAttachedGuardrails(evaluatorIds: readonly string[]): Promise<GatewayAttachedGuardrail[]> {
    return this.guardrails.findAttached({ evaluatorIds });
  }

  findGuardrailsStoppedBy(input: {
    evaluator: Evaluator;
    label?: string;
    nothingRuns?: boolean;
  }): Promise<GatewayStoppedGuardrail[]> {
    return this.guardrails.findStoppedBy(input);
  }

  guardrailsMayAttach(
    input: Parameters<GatewayGuardrailService["assertMayAttach"]>[0],
  ): Promise<void> {
    return this.guardrails.assertMayAttach(input);
  }

  guardrailList(projectId: string): Promise<ListedGatewayGuardrail[]> {
    return this.guardrails.list(projectId);
  }

  findGuardrail(input: {
    id: string;
    projectId: string;
  }): Promise<GatewayGuardrailResource | null> {
    return this.guardrails.findById(input);
  }

  listGuardrailEvaluators(projectId: string): Promise<GatewayGuardrailEvaluator[]> {
    return this.guardrails.listEvaluators(projectId);
  }

  getGuardrailEvaluator(input: {
    projectId: string;
    evaluatorId: string;
    label: string | null;
  }): Promise<GatewayGuardrailEvaluator> {
    return this.guardrails.getEvaluator(input);
  }

  guardrailCreate(input: CreateGatewayGuardrailInput): Promise<GatewayGuardrailResource> {
    return this.guardrails.create(input);
  }

  guardrailUpdate(input: UpdateGatewayGuardrailInput): Promise<GatewayGuardrailResource> {
    return this.guardrails.update(input);
  }

  guardrailArchive(input: ArchiveGatewayGuardrailInput): Promise<void> {
    return this.guardrails.archive(input);
  }

  async loadConfigurationPersistence(input: {
    organizationId: string;
    traceProjectId: string | null;
    guardrailAttachments: GatewayConfigGuardrailAttachment[];
  }): Promise<GatewayConfigBundlePersistence> {
    const cacheRules = await this.cacheRules.listEnabledForOrganization(input.organizationId);
    return { cacheRules, ...(await this.guardrails.bundleFor(input)) };
  }

  guardrailBundle(input: {
    traceProjectId: string | null;
    guardrailAttachments: readonly GatewayConfigGuardrailAttachment[];
  }): Promise<GatewayGuardrailBundle> {
    return this.guardrails.bundleFor(input);
  }
}

export type {
  ArchiveBudgetInput,
  BudgetCheckInput,
  BudgetCheckResult,
  BudgetListWithHealth,
  CreateBudgetInput,
  GatewayBudgetWithSeats,
  UpdateBudgetInput,
};
