/** One decision against one collected snapshot: decided, logged when denied, explained on ask. */
import { ALL_PERMISSIONS, type AuthzPermission } from "@langwatch/authorization";
import {
  askerCountsAsAdmin,
  scopeOrganizationId,
  type AuthzAsker,
  type AuthzDecision,
  type AuthzEngine,
  type AuthzPrincipalRef,
  type AuthzScopeRef,
  type CollectedGrants,
} from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";

import { honouredShareLinks } from "../rules/personal-share-link.rules.ts";
import type { AuthzGrantSnapshotService } from "./authz-grant-snapshot.service.ts";
import type { AuthzPersonalProjectLookService } from "./authz-personal-project-look.service.ts";
import type { AuthzPersonalProjectsService } from "./authz-personal-projects.service.ts";

const decisions = createLogger("langwatch:authz:decisions");

type AuthzDecisionOptions = {
  engine: AuthzEngine;
  snapshots: AuthzGrantSnapshotService;
  personalProjects: Pick<AuthzPersonalProjectsService, "findAt">;
  looks: Pick<AuthzPersonalProjectLookService, "recordDecision">;
};

export class AuthzDecisionService {
  static create(options: AuthzDecisionOptions): AuthzDecisionService {
    return new AuthzDecisionService(options);
  }

  private readonly engine: AuthzDecisionOptions["engine"];
  private readonly snapshots: AuthzDecisionOptions["snapshots"];
  private readonly personalProjects: AuthzDecisionOptions["personalProjects"];
  private readonly looks: AuthzDecisionOptions["looks"];

  private constructor(options: AuthzDecisionOptions) {
    this.engine = options.engine;
    this.snapshots = options.snapshots;
    this.personalProjects = options.personalProjects;
    this.looks = options.looks;
  }

  /**
   * check() plus the collected snapshot - for adapters that must also surface legacy context
   * fields (the tRPC middleware sets ctx.organizationRole from it). For an api-key principal
   * the snapshot returned is the KEY's, not the owner's: the owner only ever caps.
   */
  async checkDetailed({
    principal,
    permission,
    scope,
    recordsLook = true,
  }: {
    principal: AuthzPrincipalRef;
    permission: AuthzPermission;
    scope: AuthzScopeRef;
    recordsLook?: boolean | undefined;
  }): Promise<{
    decision: AuthzDecision;
    grants: CollectedGrants;
  }> {
    const organizationId = scopeOrganizationId(scope);
    const [asker, resourceGrants, personalProject] = await Promise.all([
      this.snapshots.collectWithOwnerCeiling({ principal, organizationId }),
      this.snapshots.findResourceGrantsFor(scope),
      this.personalProjects.findAt({ scope, permissions: [permission] }),
    ]);
    const { grants, ownerGrants, keyOrigin } = asker;
    const decision = this.engine.decideWithCeiling({
      keyGrants: grants,
      ownerGrants,
      keyOrigin,
      permission,
      scope,
      personalProject,
      demoProjectId: this.snapshots.findDemoProjectId(),
      resourceGrants: resourceGrants && honouredShareLinks({ resourceGrants, personalProject }),
    });
    this.recordDenial({ decision, asker });
    if (recordsLook) await this.looks.recordDecision({ decision, asker, personalProject });

    return { decision, grants };
  }

  /**
   * The caller's full effective permission set at a scope — the frontend's single source of
   * truth (useCan). Computed by testing the whole registry against one collected snapshot:
   * pure decides over ~126 permissions.
   */
  async effectivePermissions({
    principal,
    scope,
  }: {
    principal: AuthzPrincipalRef;
    scope: AuthzScopeRef;
  }): Promise<AuthzPermission[]> {
    const { heldAt } = await this.collectForScope({ principal, scope });

    return heldAt(scope);
  }

  /**
   * The set at the scope plus the set at its organization, both decided against ONE collected
   * snapshot: a member with no grant on the project still holds the organization floor.
   */
  async effectivePermissionsWithOrganization({
    principal,
    scope,
  }: {
    principal: AuthzPrincipalRef;
    scope: AuthzScopeRef;
  }): Promise<{ permissions: AuthzPermission[]; organizationPermissions: AuthzPermission[] }> {
    const { heldAt } = await this.collectForScope({ principal, scope });
    const permissions = heldAt(scope);
    if (scope.type === "organization") return { permissions, organizationPermissions: permissions };

    return {
      permissions,
      organizationPermissions: heldAt({ type: "organization", id: scopeOrganizationId(scope) }),
    };
  }

  /** One snapshot load, then a pure registry walk at any scope of the same organization. */
  private async collectForScope({
    principal,
    scope,
  }: {
    principal: AuthzPrincipalRef;
    scope: AuthzScopeRef;
  }): Promise<{ heldAt: (at: AuthzScopeRef) => AuthzPermission[] }> {
    const organizationId = scopeOrganizationId(scope);
    const [{ grants, ownerGrants, keyOrigin }, resourceGrants, personalProject] = await Promise.all(
      [
        this.snapshots.collectWithOwnerCeiling({ principal, organizationId }),
        this.snapshots.findResourceGrantsFor(scope),
        this.personalProjects.findAt({ scope, permissions: ALL_PERMISSIONS }),
      ],
    );
    const demo = this.snapshots.findDemoProjectId();
    const honoured = resourceGrants && honouredShareLinks({ resourceGrants, personalProject });
    const heldAt = (at: AuthzScopeRef): AuthzPermission[] =>
      ALL_PERMISSIONS.filter(
        (permission) =>
          this.engine.decideWithCeiling({
            keyGrants: grants,
            ownerGrants,
            keyOrigin,
            permission,
            scope: at,
            personalProject: at === scope ? personalProject : null,
            demoProjectId: demo,
            resourceGrants: at === scope ? honoured : undefined,
          }).allowed,
      );

    return { heldAt };
  }

  /**
   * ADR-092 §6 — render the walk for a decision against the CURRENT grant
   * snapshot, not the one the decision was made against: a grant write between the decision
   * and this call changes the rendered walk.
   */
  async explainDecision({ decision }: { decision: AuthzDecision }): Promise<string[]> {
    const grants = await this.snapshots.collectCached({
      principal: decision.principal,
      organizationId: scopeOrganizationId(decision.scope),
    });

    return this.engine.explain({ decision, grants });
  }

  /**
   * ADR-092 §6 step RECORD, as far as it goes today: one structured line per
   * DENY, carrying the facts a mismatch investigation starts from.
   */
  recordDenial({ decision, asker }: { decision: AuthzDecision; asker: AuthzAsker }): void {
    if (decision.allowed) {
      return;
    }

    decisions.info(
      {
        principalType: decision.principal.type,
        principalId: decision.principal.type === "anonymous" ? undefined : decision.principal.id,
        permission: decision.permission,
        scopeType: decision.scope.type,
        scopeId: decision.scope.id,
        organizationId: scopeOrganizationId(decision.scope),
        denialReason: decision.denialReason,
        askerCountsAsAdmin: askerCountsAsAdmin(asker),
      },
      "authz decision denied",
    );
  }
}
