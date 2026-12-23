import type {
  AuthzDecision,
  AuthzScopeRef,
  CollectedBinding,
  CollectedGrants,
  PersonalProjectLook,
  ResourceGrant,
} from "./authz.ts";
/**
 * Pure deterministic resolver over CollectedGrants; walk order here, other
 * rules in siblings (ADR-092 §2). Legacy quirks tagged for staged removal.
 */
import {
  type ApiKeyOrigin,
  type PersonalProject,
  type PersonalProjectAccess,
  personalProjectAccess,
} from "./personal-project.ts";
import { isKeptOnPersonalProject } from "./personal-workspace.ts";
import { scopeChain, type ScopeChainLink } from "./scope.ts";
import {
  findBindingsStep,
  type DecideContext,
  findDemoProjectStep,
  denyStep,
  findOrganizationMembershipGateStep,
  findOrganizationRoleFloorStep,
  findPersonalProjectRightStep,
  findResourceGrantStep,
} from "./walk.ts";

/**
 * The one resolver, as a service class (app-layer idiom). Stateless and
 * pure by construction: every method is a function of its arguments alone,
 * so one instance serves any number of callers.
 */
export class AuthzEngine {
  /** One principal's grants alone: ask `decideWithCeiling` wherever a scope may be personal. */
  decide({
    grants,
    permission,
    scope,
    demoProjectId,
    resourceGrants,
    personalProjectAccess: access = null,
  }: {
    grants: CollectedGrants;
    permission: string;
    scope: AuthzScopeRef;
    /** Pass process.env.DEMO_PROJECT_ID; parameterised for purity. */
    demoProjectId?: string | null;
    /** ADR-092 §8 — grants at the resource tier, collected for `scope`'s
     *  resource links (collectResourceGrants). Ignored for non-resource
     *  scopes. */
    resourceGrants?: readonly ResourceGrant[];
    /** Worked out by `decideWithCeiling`, which knows whose key asks; null, the rule is silent. */
    personalProjectAccess?: PersonalProjectAccess | null;
  }): AuthzDecision {
    const chain = scopeChain(scope);
    const context: DecideContext = {
      grants,
      permission,
      scope,
      demoProjectId,
      resourceGrants,
      chain,
      chainBindings: grants.bindings.filter((binding) =>
        chain.some(
          (link) => link.scopeType === binding.scopeType && link.scopeId === binding.scopeId,
        ),
      ),
      personalProjectAccess: access,
      base: {
        permission,
        scope,
        principal: grants.principal,
        audience: "member",
      },
    };

    // The order IS the contract — each step answers or defers to the next.
    return (
      findDemoProjectStep(context) ??
      findOrganizationMembershipGateStep(context) ??
      findOrganizationRoleFloorStep(context) ??
      findPersonalProjectRightStep(context) ??
      findBindingsStep(context) ??
      findResourceGrantStep(context) ??
      denyStep(context)
    );
  }

  /**
   * ADR-092 §9 — the API-key owner ceiling as engine algebra:
   * effective(key) = grants(key) ∩ grants(owner). Service keys (no owner)
   * have no ceiling.
   */
  decideWithCeiling({
    keyGrants,
    ownerGrants,
    keyOrigin = null,
    permission,
    scope,
    personalProject,
    demoProjectId,
    resourceGrants,
  }: {
    keyGrants: CollectedGrants;
    ownerGrants: CollectedGrants | null;
    /** Omitted, a key never counts as the owner's or an admin's: at most its grants decide. */
    keyOrigin?: ApiKeyOrigin | null;
    permission: string;
    scope: AuthzScopeRef;
    /** Null where the scope is no personal project, or the permission is kept. Never optional. */
    personalProject: PersonalProject | null;
    demoProjectId?: string | null;
    resourceGrants?: readonly ResourceGrant[];
  }): AuthzDecision {
    const access =
      personalProject === null || isKeptOnPersonalProject(permission)
        ? null
        : personalProjectAccess({
            personalProject,
            scope,
            permission,
            asker: { grants: keyGrants, ownerGrants, keyOrigin },
          });
    const keyDecision = this.decide({
      grants: keyGrants,
      permission,
      scope,
      demoProjectId,
      resourceGrants,
      personalProjectAccess: access,
    });
    const answer = withPersonalProjectLook({
      decision: keyDecision,
      access,
      ownerUserId: personalProject?.ownerUserId ?? null,
    });
    // The right is itself the user's side of the ceiling: it answers these views and no others.
    if (!answer.allowed || !ownerGrants || access === "right") return answer;

    const ownerDecision = this.decide({
      grants: ownerGrants,
      permission,
      scope,
      demoProjectId,
      resourceGrants,
      personalProjectAccess: access,
    });
    if (ownerDecision.allowed) return answer;

    return {
      ...keyDecision,
      allowed: false,
      via: undefined,
      matchedBinding: undefined,
      denialReason: "owner-ceiling",
    };
  }

  private explainBindingLine({
    binding,
    chain,
    decision,
  }: {
    binding: CollectedBinding;
    chain: readonly ScopeChainLink[];
    decision: AuthzDecision;
  }): string {
    const who = binding.viaGroupId ? ` (via group ${binding.viaGroupId})` : "";
    const label = `${binding.roleKey} @ ${binding.scopeType.toLowerCase()} ${binding.scopeId}${who}`;
    const onChain = chain.some(
      (link) => link.scopeType === binding.scopeType && link.scopeId === binding.scopeId,
    );
    if (!onChain) return `  - ${label} — filtered out: not on this scope chain`;
    const matched =
      decision.matchedBinding === binding
        ? "GRANTS the permission"
        : `does not grant ${decision.permission}`;
    return `  - ${label} — ${matched}`;
  }

  explain({ decision, grants }: { decision: AuthzDecision; grants: CollectedGrants }): string[] {
    const lines: string[] = [];
    const scopeLabel = `${decision.scope.type} ${decision.scope.id}`;
    lines.push(`${decision.allowed ? "GRANTED" : "DENIED"} ${decision.permission} @ ${scopeLabel}`);

    if (decision.via === "demo-project") {
      lines.push("granted: demo project (read-only demo-viewer set)");
      return lines;
    }
    if (decision.via === "org-role-floor") {
      lines.push("granted: every organization member holds this permission");
      return lines;
    }
    if (decision.via === "personal-project-right") {
      lines.push("granted: the right to look inside personal projects, with overseer access on");
      return lines;
    }
    if (decision.via === "resource-grant") {
      lines.push(
        "granted: a resource-tier grant on this resource (or a shareable ancestor) covers it",
      );
      return lines;
    }

    const chain = scopeChain(decision.scope);
    lines.push(`collected ${grants.bindings.length} binding(s):`);
    for (const binding of grants.bindings) {
      lines.push(this.explainBindingLine({ binding, chain, decision }));
    }
    if (!decision.allowed) {
      lines.push(`denial reason: ${decision.denialReason ?? "unknown"}`);
    }
    return lines;
  }
}

/** Names what opened a personal project. Not a look: a shared trace, which is the owner's own
 *  doing, the demo project, and what grants alone decide while overseer access is on. */
function withPersonalProjectLook({
  decision,
  access,
  ownerUserId,
}: {
  decision: AuthzDecision;
  access: PersonalProjectAccess | null;
  ownerUserId: string | null;
}): AuthzDecision {
  const isLook = decision.via === "binding" || decision.via === "personal-project-right";
  if (!isLook || access === null || access === "closed" || access === "grant") return decision;
  const personalProjectLook: PersonalProjectLook = { ownerUserId, because: access };
  return { ...decision, personalProjectLook };
}
