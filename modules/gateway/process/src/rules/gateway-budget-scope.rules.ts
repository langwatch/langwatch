import { GatewayScopeOrgMismatchError } from "@langwatch/gateway-contract";

import type {
  CreateBudgetInput,
  GatewayBudgetScope,
} from "../repositories/gateway-budget.repository.ts";

/** A budget is filed under the caller's organization, so an org scope must name that one. */
export function assertOrganizationScopeIsOwn(input: CreateBudgetInput): void {
  if (input.scope.kind === "ORGANIZATION" && input.scope.organizationId !== input.organizationId) {
    throw new GatewayScopeOrgMismatchError("organization");
  }
}

/** The scope as a reach check reads it. */
export function toGatewayBudgetScope(input: CreateBudgetInput["scope"]): GatewayBudgetScope {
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

/** What a refusal calls a scope that no active key reaches. */
export function unreachableScopeTypeOf(
  kind: "TEAM" | "PROJECT" | "GROUP",
): "team" | "project" | "group" {
  if (kind === "TEAM") return "team";
  return kind === "PROJECT" ? "project" : "group";
}
