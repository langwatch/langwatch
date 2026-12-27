import {
  GatewayBudgetScopeUnreachableError,
  GatewayScopeOrgMismatchError,
} from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type {
  CreateBudgetInput,
  GatewayBudgetRepository,
  GatewayBudgetScope,
} from "../../../repositories/gateway-budget.repository.ts";
import {
  isGroupNotFound,
  isMemberNotFound,
} from "../../../rules/gateway-organization-peer.rules.ts";
import { assertProjectInOrganization } from "../../../rules/gateway-project-scope.rules.ts";
import type { GatewayBudgetOrganizations } from "../../../services/gateway.service.ts";
import type { GatewayBudgetScopeReadService } from "./gateway-budget-scope-read.service.ts";

type Dependencies = {
  repository: Pick<GatewayBudgetRepository, "assertScopeWithinOrganization">;
  projects: Pick<ProjectApi, "findWithTeam">;
  organizations: Pick<GatewayBudgetOrganizations, "getGroup" | "getMember">;
  scopes: Pick<GatewayBudgetScopeReadService, "scopeReach">;
};

/** Refuses a new budget whose scope is another organization's, or that no active key reaches. */
export class GatewayBudgetScopeCheckService {
  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): GatewayBudgetScopeCheckService {
    return new GatewayBudgetScopeCheckService(deps);
  }

  async assertScopeAllowed(input: CreateBudgetInput): Promise<void> {
    assertOrganizationScopeIsOwn(input);
    await this.#assertProjectScopesBelongToOrganization(input);
    // Ownership before reach: a scope from another tenant is refused as that, never as unreachable.
    await this.#deps.repository.assertScopeWithinOrganization(input);
    await this.#assertOrganizationScopesBelongToOrganization(input);
    await this.#assertScopeIsReachable(input);
  }

  /** A PRINCIPAL or GROUP scope must name a person or group of the budget's own organization. */
  async #assertOrganizationScopesBelongToOrganization(input: CreateBudgetInput): Promise<void> {
    if (input.scope.kind === "PRINCIPAL") {
      // The named user must belong to the organization, or the budget would never
      // match their traffic (PRINCIPAL spans only their organization's keys).
      const isMember = await this.#deps.organizations
        .getMember({ organizationId: input.organizationId, userId: input.scope.principalUserId })
        .then(
          () => true,
          (error: unknown) => {
            if (isMemberNotFound(error)) return false;

            throw error;
          },
        );
      if (!isMember) {
        throw new GatewayScopeOrgMismatchError("user");
      }
    }

    if (input.scope.kind === "GROUP") {
      // The scope id is request-supplied: without this a caller could put a
      // per-member budget on another tenant's group.
      await this.#deps.organizations
        .getGroup({ organizationId: input.organizationId, groupId: input.scope.groupId })
        .catch((error: unknown) => {
          if (isGroupNotFound(error)) throw new GatewayScopeOrgMismatchError("group");

          throw error;
        });
    }
  }

  async #assertScopeIsReachable(input: CreateBudgetInput): Promise<void> {
    if (input.allowUnreachable) {
      return;
    }

    const kind = input.scope.kind;
    if (kind !== "TEAM" && kind !== "PROJECT" && kind !== "GROUP") {
      return;
    }

    const scope = toGatewayBudgetScope(input.scope);
    const reach = await this.#deps.scopes.scopeReach({
      organizationId: input.organizationId,
      scope,
    });
    if (reach.activeKeyCount === 0 || reach.reachable) {
      return;
    }

    const scopeType = unreachableScopeTypeOf(kind);

    throw new GatewayBudgetScopeUnreachableError({
      scopeType,
      reachableProjectIds: reach.reachableProjectIds,
    });
  }

  async #assertProjectScopesBelongToOrganization(input: CreateBudgetInput): Promise<void> {
    if (input.scope.kind === "PROJECT") {
      await this.#assertProjectBelongsToOrganization(input.scope.projectId, input.organizationId);
    }

    if (input.scope.kind === "ATTRIBUTED_USER" && input.scope.anchorProjectId) {
      await this.#assertProjectBelongsToOrganization(
        input.scope.anchorProjectId,
        input.organizationId,
      );
    }
  }

  async #assertProjectBelongsToOrganization(
    projectId: string,
    organizationId: string,
  ): Promise<void> {
    const project = await this.#deps.projects.findWithTeam(projectId);
    assertProjectInOrganization({ project, organizationId });
  }
}

/** A budget is filed under the caller's organization, so an org scope must name that one. */
function assertOrganizationScopeIsOwn(input: CreateBudgetInput): void {
  if (input.scope.kind === "ORGANIZATION" && input.scope.organizationId !== input.organizationId) {
    throw new GatewayScopeOrgMismatchError("organization");
  }
}

function toGatewayBudgetScope(input: CreateBudgetInput["scope"]): GatewayBudgetScope {
  switch (input.kind) {
    case "TEAM":
      return { scopeType: "TEAM", scopeId: input.teamId };
    case "PROJECT":
      return { scopeType: "PROJECT", scopeId: input.projectId };
    case "GROUP":
      return { scopeType: "GROUP", scopeId: input.groupId };
    default:
      throw new Error(`Scope ${input.kind} is not reach-checked`);
  }
}

function unreachableScopeTypeOf(kind: "TEAM" | "PROJECT" | "GROUP") {
  if (kind === "TEAM") return "team";
  return kind === "PROJECT" ? "project" : "group";
}
