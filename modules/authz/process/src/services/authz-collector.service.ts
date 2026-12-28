/**
 * ADR-092 §2 — COLLECT: the policy half of reading authorization data. The
 * queries live behind AuthzReadRepository (the app's Prisma implementation); this service
 * owns what the rows MEAN: group expansion, the lenient custom-role parse, share-link
 */
import type { ShareableResourceKind } from "@langwatch/authorization";
import type {
  ApiKeyOrigin,
  AuthzPrincipalRef,
  AuthzScopeRef,
  CollectedGrants,
  GrantAudience,
  ResourceGrant,
} from "@langwatch/authz-contract";
import { type Instant, Temporal, nowInstant } from "@langwatch/time";

import type { AuthzOrganizationPolicyRepository } from "../repositories/authz-organization-policy.repository.ts";
import type {
  AuthzReadRepository,
  CustomRolePermissionsRow,
  ScopeLineageRepository,
  ShareLinkRow,
} from "../repositories/authz-read.repository.ts";
import { liveBindings } from "../rules/grant-expiry.rules.ts";

type AuthzCollectorOptions = {
  reader: AuthzReadRepository;
  /** Where scope refs read lineage from; omitted = the reader, read afresh every time. */
  lineage?: Pick<ScopeLineageRepository, "findProjectLineage" | "findTeamOrganization">;
  /** Injected so binding and share-link liveness are testable at their exact boundary. */
  now?: () => Instant;
  /** The organisation's settings (ADR-201 §2); required, so no composition reads them as off. */
  policies: Pick<AuthzOrganizationPolicyRepository, "getPolicy">;
};

export class AuthzCollectorService {
  static create(options: AuthzCollectorOptions): AuthzCollectorService {
    return new AuthzCollectorService(options);
  }

  private readonly now: () => Instant;
  private readonly reader: AuthzReadRepository;
  private readonly policies: AuthzCollectorOptions["policies"];
  private readonly lineage: Pick<
    ScopeLineageRepository,
    "findProjectLineage" | "findTeamOrganization"
  >;

  private constructor(options: AuthzCollectorOptions) {
    this.reader = options.reader;
    this.lineage = options.lineage ?? options.reader;
    this.now = options.now ?? nowInstant;
    this.policies = options.policies;
  }

  /**
   * Resolve a scope reference from the ids a request carries. Project ids are resolved to
   * their owning team + organization (the tenant comes from the resource, never from the
   * caller — same posture as the legacy project path).
   */
  async findScopeRef({
    projectId,
    teamId,
    organizationId,
  }: {
    projectId?: string;
    teamId?: string;
    organizationId?: string;
  }): Promise<AuthzScopeRef | null> {
    if (projectId) {
      const lineage = await this.lineage.findProjectLineage({ projectId });
      if (!lineage) {
        return null;
      }

      return {
        type: "project",
        id: projectId,
        teamId: lineage.teamId,
        organizationId: lineage.organizationId,
        ...(lineage.kind === undefined ? {} : { kind: lineage.kind }),
        ...personalFactsOf(lineage),
      };
    }

    if (teamId) {
      const team = await this.lineage.findTeamOrganization({ teamId });
      if (!team) {
        return null;
      }

      return {
        type: "team",
        id: teamId,
        organizationId: team.organizationId,
        ...personalFactsOf(team),
        ...(team.name === undefined ? {} : { name: team.name }),
      };
    }

    if (organizationId) {
      return { type: "organization", id: organizationId };
    }

    return null;
  }

  /**
   * Resolve a resource-tier scope from a stored resource's own facts.
   */
  async findResourceScopeRef({
    projectId,
    kind,
    id,
    parentThreadId,
    shareTokens,
  }: {
    projectId: string;
    kind: ShareableResourceKind;
    id: string;
    parentThreadId?: string;
    shareTokens?: readonly string[];
  }): Promise<AuthzScopeRef | null> {
    const lineage = await this.lineage.findProjectLineage({ projectId });
    if (!lineage) {
      return null;
    }

    return {
      type: "resource",
      kind,
      id,
      parents:
        kind === "trace" && parentThreadId ? [{ kind: "thread", id: parentThreadId }] : undefined,
      shareTokens,
      projectId,
      teamId: lineage.teamId,
      organizationId: lineage.organizationId,
      ...personalFactsOf(lineage),
    };
  }

  /**
   * Whose a scope a caller built by hand is. An archived project has no lineage of its own, so
   * its team answers for it. A scope nothing answers for is personal and nobody's, never shared.
   */
  async findPersonalOwner(
    scope: Exclude<AuthzScopeRef, { type: "organization" }>,
  ): Promise<{ isPersonal: boolean; ownerUserId: string | null }> {
    const projectId = scope.type === "resource" ? scope.projectId : scope.id;
    const teamId = scope.type === "team" ? scope.id : scope.teamId;
    const project =
      scope.type === "team" ? null : await this.lineage.findProjectLineage({ projectId });
    const found = project ?? (await this.lineage.findTeamOrganization({ teamId }));
    return { isPersonal: found?.isPersonal ?? true, ownerUserId: found?.ownerUserId ?? null };
  }

  /**
   * The user an API key belongs to, for the ADR-092 §9 owner ceiling, and who made it.
   * AuthzService asks through here rather than holding its own reader: the
   * collector is the one seam in front of storage.
   */
  async findApiKeyOwner({ apiKeyId }: { apiKeyId: string }): Promise<ApiKeyOrigin | null> {
    return this.reader.findApiKeyOwner(apiKeyId);
  }

  async collectGrants({
    principal,
    organizationId,
    reader,
  }: {
    principal: AuthzPrincipalRef;
    organizationId: string;
    /**
     * An already-open pass, for a caller collecting SEVERAL snapshots that feed one decision
     * (the api-key ceiling intersects the key's and the owner's): sharing the pass shares its
     * routing decision, so a gate expiry between the collects cannot intersect a legacy
     */
    reader?: AuthzReadRepository;
  }): Promise<CollectedGrants> {
    switch (principal.type) {
      case "anonymous":
        // No session, no queries: an anonymous caller holds nothing except
        // what resource grants with the `anyone` audience give at decide
        // time.
        return {
          principal,
          organizationId,
          organizationRole: null,
          isOrgMember: false,
          membershipDisabled: false,
          bindings: [],
          customRolePermissions: new Map(),
        };
      // One pass, one head. A collect is several reads and the reader in
      // front of them may route per organization on a cached, TTL-bounded
      // decision; opening a pass fixes that decision for the whole snapshot,
      // so an expiry mid-collect cannot hand the engine half a legacy
      // binding list and half a ledger one (`beginPass` on the port).
      case "apiKey":
        return this.collectApiKeyGrants({
          principal,
          organizationId,
          reader: reader ?? this.beginPass(),
        });
      case "user":
        return this.collectUserGrants({
          principal,
          organizationId,
          reader: reader ?? this.beginPass(),
        });
      default: {
        // A principal kind added to the union without a collect path here
        // would otherwise silently resolve to "no grants" - a fail-open
        // shape. Fail loudly instead.
        const unreachable: never = principal;

        throw new Error(`unhandled authz principal type: ${JSON.stringify(unreachable)}`);
      }
    }
  }

  /**
   * ADR-092 §8 / stage A5 — resource-tier grants for a resource scope's
   * SHIM: storage is the ADR-057 `ShareLink` table, read as grants of
   * `traces:view` with the audience its visibility implies. Two ADR-057
   */
  async collectResourceGrants({ scope }: { scope: AuthzScopeRef }): Promise<ResourceGrant[]> {
    if (scope.type !== "resource") {
      return [];
    }

    if (!scope.shareTokens || scope.shareTokens.length === 0) {
      return [];
    }

    const links: { kind: ShareableResourceKind; id: string }[] = [
      { kind: scope.kind, id: scope.id },
    ];
    if (scope.parents) {
      links.push(...scope.parents);
    }

    // Same one-pass discipline as collectGrants above: the composition root holds ONE reader
    // for the process's lifetime, and a routed reader's head decision is memoized per
    // instance. A gated read taken on that instance directly would pin the organization's head
    // until the pod restarted — defeating the rollback lever. The pass-scoped reader pins for
    // exactly this read and is then dropped.
    const rows = await this.beginPass().findShareLinks({
      projectId: scope.projectId,
      tokens: scope.shareTokens,
      links,
    });
    const now = this.now();

    return rows
      .filter((row) => this.isLiveShareLink(row, now))
      .map((row) => ({
        kind: this.kindForResourceType(row.resourceType),
        id: row.resourceId,
        projectId: row.projectId,
        permission: "traces:view",
        // The row's own project anchors both the grant and its audience: a
        // row can only be reached through a query already scoped to this
        // project, and taking the audience from anywhere else would let a
        // grant name a project it does not sit in.
        audience: this.audienceForVisibility({
          visibility: row.visibility,
          organizationId: scope.organizationId,
          projectId: row.projectId,
        }),
        ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
      }));
  }

  /** The reader for ONE snapshot: the routing decision behind it is taken
   *  once and held for every read the snapshot is built from. A reader that
   *  owns a single head offers no `beginPass` and is used directly. Public
   *  so a caller pairing snapshots can hand the same pass to each collect. */
  beginPass(): AuthzReadRepository {
    return this.reader.beginPass?.() ?? this.reader;
  }

  private async collectApiKeyGrants({
    principal,
    organizationId,
    reader,
  }: {
    principal: Extract<AuthzPrincipalRef, { type: "apiKey" }>;
    organizationId: string;
    reader: AuthzReadRepository;
  }): Promise<CollectedGrants> {
    const bindings = liveBindings({
      bindings: await reader.findApiKeyBindings({ apiKeyId: principal.id, organizationId }),
      nowMs: this.now().epochMilliseconds,
    });

    return {
      principal,
      organizationId,
      // A key has no OrganizationUser row and no TeamUser rows of its own:
      // its bindings are the whole story, and the owner's grants enter only
      // as the §9 ceiling, never as an addition.
      organizationRole: null,
      isOrgMember: false,
      // A key holds no membership of its own, so it is never "disabled" -
      // a disabled OWNER bites through the §9 ceiling instead, where the
      // owner's own snapshot reports it.
      membershipDisabled: false,
      bindings,
      customRolePermissions: await this.prefetchCustomRolePermissions({
        principal,
        organizationId,
        customRoleIds: this.dedupeCustomRoleIds(bindings),
        reader,
      }),
    };
  }

  private async collectUserGrants({
    principal,
    organizationId,
    reader,
  }: {
    principal: Extract<AuthzPrincipalRef, { type: "user" }>;
    organizationId: string;
    reader: AuthzReadRepository;
  }): Promise<CollectedGrants> {
    const [membership, directBindings, groupBindings, policy] = await Promise.all([
      reader.findOrganizationMembership({
        userId: principal.id,
        organizationId,
      }),
      reader.findUserBindings({ userId: principal.id, organizationId }),
      reader.findGroupBindings({
        userId: principal.id,
        organizationId,
      }),
      this.policies.getPolicy({ organizationId }),
    ]);

    // Ended bindings drop here, once, for every principal: nothing is written when the moment
    // passes and no epoch is bumped, so a snapshot cached before it answers until its 30s bound.
    const bindings = liveBindings({
      bindings: [...directBindings, ...groupBindings],
      nowMs: this.now().epochMilliseconds,
    });
    // A seat-disabled membership is NOT a membership: the person keeps their row, their role
    // and everything they did, and holds no access until an admin re-enables them
    // (seat-reconciliation.feature). Reporting it as a membership is what let a disabled
    // member keep every permission - only the org switcher hid the organization, and a direct
    // call still worked.
    const isOrgMember = membership != null && !membership.disabled;

    return {
      principal,
      organizationId,
      organizationRole: isOrgMember ? membership.role : null,
      isOrgMember,
      membershipDisabled: membership?.disabled ?? false,
      ...(policy.braidsOrganizationAdminsOnly ? { braidsOrganizationAdminsOnly: true } : {}),
      bindings,
      customRolePermissions: await this.prefetchCustomRolePermissions({
        principal,
        organizationId,
        customRoleIds: this.dedupeCustomRoleIds(bindings),
        reader,
      }),
    };
  }

  private async prefetchCustomRolePermissions({
    principal,
    organizationId,
    customRoleIds,
    reader,
  }: {
    principal: AuthzPrincipalRef;
    organizationId: string;
    customRoleIds: string[];
    reader: AuthzReadRepository;
  }): Promise<Map<string, readonly string[]>> {
    if (customRoleIds.length === 0) {
      return new Map();
    }

    return this.parseCustomRolePermissions(
      await reader.findCustomRolePermissions({
        organizationId,
        principal,
        customRoleIds,
      }),
    );
  }

  /**
   * Lenient parse, matching the legacy tRPC resolver's net behaviour: malformed or non-array
   * permission JSON degrades to an empty list, which the engine treats as "fall through to
   * the built-in bag", never as a grant.
   */
  private parseCustomRolePermissions(
    rows: CustomRolePermissionsRow[],
  ): Map<string, readonly string[]> {
    const map = new Map<string, readonly string[]>();
    for (const row of rows) {
      const permissions = Array.isArray(row.permissions)
        ? row.permissions.filter((value): value is string => typeof value === "string")
        : [];
      map.set(row.id, permissions);
    }

    return map;
  }

  private isLiveShareLink(row: ShareLinkRow, now: Instant): boolean {
    if (row.expiresAt != null && Temporal.Instant.compare(row.expiresAt, now) <= 0) {
      return false;
    }

    if (row.maxViews != null && row.viewCount >= row.maxViews) {
      return false;
    }

    return true;
  }

  private kindForResourceType(resourceType: ShareLinkRow["resourceType"]): ShareableResourceKind {
    switch (resourceType) {
      case "TRACE":
        return "trace";
      case "THREAD":
        return "thread";
      default: {
        // A resource type added to the stored enum without a kind here would
        // otherwise need a fallback, and any fallback is a grant matched at a
        // node the resource does not sit at.
        const unreachable: never = resourceType;

        throw new Error(`unhandled share link resource type: ${String(unreachable)}`);
      }
    }
  }

  /**
   * The ADR-057 visibility a link was created with, as the ADR-092 audience
   * it means.
   */
  private audienceForVisibility({
    visibility,
    organizationId,
    projectId,
  }: {
    visibility: ShareLinkRow["visibility"];
    organizationId: string;
    projectId: string;
  }): GrantAudience {
    switch (visibility) {
      case "PUBLIC":
        return { kind: "anyone" };
      case "ORGANIZATION":
        return { kind: "organization", id: organizationId };
      case "PROJECT":
        return { kind: "project", id: projectId };
      default: {
        // A visibility added to the stored enum without an audience here
        // would otherwise fall out as undefined and read as "no audience".
        const unreachable: never = visibility;

        throw new Error(`unhandled share link visibility: ${String(unreachable)}`);
      }
    }
  }

  private dedupeCustomRoleIds(bindings: readonly { roleKey: string }[]): string[] {
    return Array.from(
      new Set(
        bindings
          .filter((binding) => binding.roleKey.startsWith("custom:"))
          .map((binding) => binding.roleKey.slice("custom:".length))
          .filter((id) => id.length > 0),
      ),
    );
  }
}

/** Left out where the lineage does not say, so the rule looks it up rather than guessing. */
function personalFactsOf({
  isPersonal,
  ownerUserId,
}: {
  isPersonal?: boolean;
  ownerUserId?: string | null;
}): { isPersonal?: boolean; ownerUserId?: string | null } {
  return isPersonal === undefined ? {} : { isPersonal, ownerUserId: ownerUserId ?? null };
}
