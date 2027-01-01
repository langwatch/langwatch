/**
 * ADR-110 -- the one migration that moves an organization onto the grants engine.
 * @see specs/migration/authz-grants-rollout.feature
 * @see dev/docs/adr/110-grant-aggregates-are-grants.md
 */

import { createHash } from "node:crypto";

import { type LedgerActor, PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";
import {
  AUTHZ_ENGINE_MIGRATION_NAME,
  roleKeyForTeamRole,
  type GrantFact,
  type LedgerPrincipal,
  type RoleFact,
} from "@langwatch/authz-contract";
import type { SystemMigration, TenantMigrationOutcome } from "@langwatch/system-migrations";
import { Temporal } from "@langwatch/time";

import type { AuthzCutoverRepository } from "../repositories/authz-cutover.repository.ts";
import type {
  AuthzMigrationRepository,
  ExternalMemberFact,
  GrantHeadRow,
  LegacyBindingRow,
  LegacyRoleRow,
  LegacyTeamRow,
  OrganizationMemberFact,
  ProjectCredentialFact,
  ResourceGrantRow,
  RoleHeadRow,
  ShareLinkFactRow,
} from "../repositories/authz-migration.repository.ts";
import {
  PRINCIPAL_TO_DB,
  SHARE_LINK_PERMISSION,
  shareVisibilityAudience,
} from "../repositories/prisma/prisma.authz-grant.mapper.ts";
import { isMigrationOwnedSource } from "../rules/authz-migration-ownership.rules.ts";
import { carriesViewerRight } from "../rules/viewer-right.rules.ts";
import { AuthzGrantIdentityService } from "../services/authz-grant-identity.service.ts";

export { AUTHZ_ENGINE_MIGRATION_NAME };

/** The system actor on every fact this migration authors: no human did it. */
export const AUTHZ_ENGINE_ACTOR_ID = "system:authz-engine" as const;

const ACTOR: LedgerActor = {
  type: "system",
  id: AUTHZ_ENGINE_ACTOR_ID,
};

/** Commands in flight at once. Sends are queue enqueues, so this bounds
 *  memory and connection pressure, not throughput. */
const SEND_CONCURRENCY = 100;

/** Commands one organization sends before it waits for the pass's queue room again. */
export const SEND_PAGE_SIZE = 500;

/** One pass's sends for one organization: aborted by `signal`, paced a page at a time. */
type SendPacing = {
  signal: AbortSignal | undefined;
  beforeChunk: (input: { size: number }) => Promise<void>;
};

/** Waits for room before a chunk that would carry the organization a page past its last wait. */
function sendPacing({
  signal,
  waitForRoom,
}: {
  signal: AbortSignal | undefined;
  waitForRoom: (() => Promise<void>) | undefined;
}): SendPacing {
  let sinceRoom = 0;
  return {
    signal,
    beforeChunk: async ({ size }) => {
      if (waitForRoom !== undefined && sinceRoom + size > SEND_PAGE_SIZE) {
        await waitForRoom();
        sinceRoom = 0;
      }
      sinceRoom += size;
    },
  };
}

/** A held report names a SAMPLE, not the world: the count is the size of the
 *  problem, the sample is enough to find it. */
const MAX_REPORTED = 50;

/**
 * The migration's door into the ledger — one command, one entity (ADR-110).
 * A send while the queue is unavailable throws `AuthzLedgerUnavailableError`, which parks
 * the organization naming the queue as the cause; the runner retries on a later pass.
 */
export type AttachGrantLedgerInput = {
  organizationId: string;
  commandId: string;
  grant: GrantFact & { actor: LedgerActor };
};

export type DefineRoleLedgerInput = {
  organizationId: string;
  commandId: string;
  role: RoleFact;
  actor: LedgerActor;
};

export type ChangeGrantRoleLedgerInput = {
  organizationId: string;
  commandId: string;
  grantId: string;
  from: string | null;
  to: string;
  actor: LedgerActor;
  occurredAtMs: number;
};

export type RevokeGrantLedgerInput = {
  organizationId: string;
  commandId: string;
  grantId: string;
  reason: string;
  actor: LedgerActor;
  occurredAtMs: number;
};

export type DeleteRoleLedgerInput = {
  organizationId: string;
  commandId: string;
  roleId: string;
  actor: LedgerActor;
  occurredAtMs: number;
};

export interface AuthzEngineLedger {
  attachGrant(args: AttachGrantLedgerInput): Promise<void>;
  defineRole(args: DefineRoleLedgerInput): Promise<void>;
  changeGrantRole(args: ChangeGrantRoleLedgerInput): Promise<void>;
  revokeGrant(args: RevokeGrantLedgerInput): Promise<void>;
  deleteRole(args: DeleteRoleLedgerInput): Promise<void>;
}

type LegacyImportAuthzGrantMigrationOptions = {
  store: AuthzMigrationRepository;
  /** Authz's own switch: the migration answers from it and turns it on once proven. */
  engineSwitch: Pick<AuthzCutoverRepository, "getEngineSwitch" | "switchOnEngine">;
  ledger: AuthzEngineLedger;
  now: () => number;
};

export class LegacyImportAuthzGrantMigration implements SystemMigration {
  readonly name = AUTHZ_ENGINE_MIGRATION_NAME;
  readonly title = "Authorization engine";
  readonly description =
    "Turns each organization's existing access into the authorization " +
    "engine's own records, verifies the engine gives the same answers, and " +
    "then has the engine answer permission checks for that organization.";
  // Finalizing changes who answers permission checks for the organization,
  // so an operator action on it takes the typed destructive confirmation.
  readonly requiresOperatorConfirmation = true;
  readonly enrolledAutomatically = true;
  // Cloud soaks first (per-organization enrollment); a later release flips
  // this once it has. Flipping it IS the self-hosted release act.
  readonly runsAutomaticallyOnSelfHosted = true;

  static create(options: LegacyImportAuthzGrantMigrationOptions): LegacyImportAuthzGrantMigration {
    return new LegacyImportAuthzGrantMigration(options);
  }

  private constructor(private readonly deps: LegacyImportAuthzGrantMigrationOptions) {}

  async migrateTenant({
    tenantId,
    signal,
    waitForRoom,
  }: {
    tenantId: string;
    signal?: AbortSignal;
    waitForRoom?: () => Promise<void>;
  }): Promise<TenantMigrationOutcome> {
    const organizationId = tenantId;
    // Already on the engine (proven by an earlier pass, an older image or the carry-over): done.
    if ((await this.deps.engineSwitch.getEngineSwitch({ organizationId })).onEngine) {
      return { status: "finalized", report: { kind: "authz_engine_already_on" } };
    }
    // Role rows before the legacy ones: a role made between the two reads is then missing here,
    // not there, so this pass restates it and never takes it for a deleted one.
    const roleHeads = await this.deps.store.findRoleHeads({ organizationId });
    const inventory = await this.readInventory(organizationId);

    // The budget handover rides every pass, monotonically upward, and it PRECEDES the
    // projection read: legacy keeps counting views while the organization is held, and this
    // write raises the usage row the read below returns.
    await this.deps.store.seedResourceGrantUsage({
      organizationId,
      seeds: sortedShareLinkRows(inventory.shareLinkRows).map((row) => ({
        grantId: row.id,
        projectId: row.projectId,
        viewCount: row.viewCount,
      })),
    });

    // The projection, read ONCE per pass (the spec's own words) — before anything is stated,
    // so nothing here waits on a fold. Staging, reconcile and the check all walk this read:
    // what this pass states is invisible to it by construction, lands as `outstanding`, and
    // the NEXT pass sees it folded and finalizes. Holding a first pass to finalize a later one
    // is the design, not a shortcut.
    const heads = { roleHeads, ...(await this.readGrantHeads(organizationId)) };
    // A derived id already stored, revoked included, keeps its layout (#9575).
    const expected = assemble({
      organizationId,
      inventory,
      ledgerHolders: ledgerHoldersOf(heads.grantRows),
      storedGrantIds: new Set(heads.grantRows.map((row) => row.id)),
      roleHeads: heads.roleHeads,
    });

    // One organization can be tens of thousands of commands: sent a page at a time, each page
    // waiting for the pass's queue room, so the proof below still runs once, after all of them.
    const sends = sendPacing({ signal, waitForRoom });
    await this.state({ organizationId, expected, heads, sends });
    await this.reconcileStale({ organizationId, expected, heads, sends });
    await this.repairDrift({ organizationId, expected, heads, sends });

    const { outstanding, diffs } = this.check({
      organizationId,
      expected,
      heads,
    });

    const counts = {
      roles: expected.roles.length,
      bindings: expected.bindingFacts.length,
      teamMemberships: expected.teamFacts.length,
      organizationFacts: expected.organizationFacts.length,
      projectCredentials: expected.credentialFacts.length,
      shareLinks: expected.shareLinks.length,
    };
    if (outstanding.length > 0 || diffs.length > 0) {
      return {
        status: "migrated",
        report: {
          kind: "authz_engine_held",
          ...counts,
          outstanding: outstanding.length,
          outstandingSample: outstanding.slice(0, MAX_REPORTED),
          totalDiffs: diffs.length,
          diffs: diffs.slice(0, MAX_REPORTED),
        },
      };
    }
    const at = Temporal.Instant.fromEpochMilliseconds(this.deps.now());
    if (!(await this.deps.engineSwitch.switchOnEngine({ organizationId, at }))) {
      // An operator pinned it off while this pass ran; the pin wins and the tenant stays held.
      return { status: "migrated", report: { kind: "authz_engine_pinned", ...counts } };
    }
    return { status: "finalized", report: { kind: "authz_engine", ...counts } };
  }

  private async readInventory(organizationId: string) {
    const [
      organizationCreatedAtMs,
      roleRows,
      bindingRows,
      members,
      teamRows,
      shareLinkRows,
      externalMembers,
      credentials,
      groupMemberships,
    ] = await Promise.all([
      this.deps.store.findOrganizationCreatedAtMs({ organizationId }),
      this.deps.store.findLegacyRoleRows({ organizationId }),
      this.deps.store.findLegacyBindingRows({ organizationId }),
      this.deps.store.findOrganizationMembers({ organizationId }),
      this.deps.store.findLegacyTeamRows({ organizationId }),
      this.deps.store.findShareLinkRows({ organizationId }),
      this.deps.store.findExternalMemberFacts({ organizationId }),
      this.deps.store.findProjectCredentialFacts({ organizationId }),
      this.deps.store.findGroupMemberships({ organizationId }),
    ]);
    return {
      organizationCreatedAtMs,
      roleRows,
      bindingRows,
      members,
      teamRows,
      shareLinkRows,
      externalMembers,
      credentials,
      groupMemberships,
    };
  }

  private async readGrantHeads(organizationId: string): Promise<Omit<HeadState, "roleHeads">> {
    const [grantRows, resourceRows] = await Promise.all([
      this.deps.store.findGrantHeadRows({ organizationId }),
      this.deps.store.findResourceGrantRows({ organizationId }),
    ]);
    return { grantRows, resourceRows };
  }

  /**
   * Roles before grants: a custom binding's roleKey names its role.
   */
  private async state({
    organizationId,
    expected,
    heads,
    sends,
  }: {
    organizationId: string;
    expected: ExpectedFacts;
    heads: HeadState;
    sends: SendPacing;
  }): Promise<void> {
    const { roles, grants } = unstated({
      organizationId,
      expected,
      heads,
    });
    await this.each({
      items: roles,
      sends,
      send: (role) =>
        this.deps.ledger.defineRole({
          organizationId,
          commandId: migrationContentId({
            kind: "role",
            id: role.roleId,
            content: role,
          }),
          role,
          actor: ACTOR,
        }),
    });
    await this.each({
      items: grants,
      sends,
      send: (fact) =>
        this.deps.ledger.attachGrant({
          organizationId,
          commandId: migrationContentId({
            kind: "grant",
            id: fact.grantId,
            content: fact,
          }),
          grant: { ...fact, actor: ACTOR },
        }),
    });
  }

  /**
   * The deny direction: a legacy row deleted while the organization was off the engine has
   * no event of its own (legacy deletes are imperative row-deletes), so any migration-owned
   * head fact whose legacy row is gone gets a compensating revocation.
   */
  private async reconcileStale({
    organizationId,
    expected,
    heads,
    sends,
  }: {
    organizationId: string;
    expected: ExpectedFacts;
    heads: HeadState;
    sends: SendPacing;
  }): Promise<void> {
    const occurredAtMs = this.deps.now();

    // Both heads: the non-resource rows, and the RESOURCE tier — a share link deleted
    // legacy-side is a live bearer token until this revokes it, and `findResourceGrantRows`
    // already fences on live rows, so no already-revoked row can be re-revoked.
    const staleGrants = [
      ...heads.grantRows
        .filter(
          (row) =>
            isMigrationOwnedSource(row.source) &&
            !row.revoked &&
            !expected.grantIds.has(row.id) &&
            !expected.retainedGrantIds.has(row.id),
        )
        .map((row) => row.id),
      ...heads.resourceRows
        .filter((row) => isMigrationOwnedSource(row.source) && !expected.grantIds.has(row.grantId))
        .map((row) => row.grantId),
    ].toSorted();
    await this.each({
      items: staleGrants,
      sends,
      send: (grantId) =>
        this.deps.ledger.revokeGrant({
          organizationId,
          // Business time in key ensures idempotency: deleted/restored rows don't collide.
          commandId: migrationContentId({
            kind: "deny:grant",
            id: grantId,
            content: { occurredAtMs },
          }),
          grantId,
          reason: "authz-engine reconciliation: legacy row no longer exists",
          actor: ACTOR,
          occurredAtMs,
        }),
    });

    const expectedRoleIds = new Set(expected.roles.map((role) => role.roleId));
    const staleRoles = heads.roleHeads
      // Every kind: the migration only runs before an organization
      // finalizes, so every role head mirrors a legacy CustomRole row; a
      // head with no such row is stale. A head already buried is not:
      // re-deleting it would append an event on every pass forever.
      .filter((head) => !head.deleted && !expectedRoleIds.has(head.id))
      .map((head) => head.id)
      .toSorted();
    await this.each({
      items: staleRoles,
      sends,
      send: (roleId) =>
        this.deps.ledger.deleteRole({
          organizationId,
          commandId: migrationContentId({
            kind: "deny:role",
            id: roleId,
            content: { occurredAtMs },
          }),
          roleId,
          actor: ACTOR,
          occurredAtMs,
        }),
    });
  }

  /**
   * Drift repair, covering the in-place legacy mutations: a binding's role reassignment
   * (onto a BUILT-IN key) and any edit to a custom role.
   */
  private async repairDrift({
    organizationId,
    expected,
    heads,
    sends,
  }: {
    organizationId: string;
    expected: ExpectedFacts;
    heads: HeadState;
    sends: SendPacing;
  }): Promise<void> {
    const occurredAtMs = this.deps.now();

    const headById = new Map(heads.grantRows.map((row) => [row.id, row]));
    const rekeys = expected.nonResourceFacts.flatMap((fact) => {
      const head = headById.get(fact.grantId);
      if (!head || head.revoked) return [];
      if (fact.roleKey === null || head.roleKey === fact.roleKey) return [];
      if (fact.roleKey.startsWith("custom:")) return [];
      return [{ grantId: fact.grantId, from: head.roleKey, to: fact.roleKey }];
    });
    await this.each({
      items: rekeys,
      sends,
      send: (rekey) =>
        this.deps.ledger.changeGrantRole({
          organizationId,
          commandId: migrationContentId({
            kind: "rekey",
            id: rekey.grantId,
            content: { to: rekey.to, occurredAtMs },
          }),
          grantId: rekey.grantId,
          from: rekey.from,
          to: rekey.to,
          actor: ACTOR,
          occurredAtMs,
        }),
    });

    // A drifted role is restated WHOLE: `defineRole` at today's business
    // time wins the head's strictly-newer guard and carries every field —
    // name, description, permissions, kind — in one mechanism.
    const roleHeadById = new Map(heads.roleHeads.map((head) => [head.id, head]));
    const redefines = expected.roles.flatMap((role) => {
      const head = roleHeadById.get(role.roleId);
      if (!head || !roleDrifted({ role, head })) return [];
      return [{ ...role, occurredAtMs }];
    });
    await this.each({
      items: redefines,
      sends,
      send: (role) =>
        this.deps.ledger.defineRole({
          organizationId,
          commandId: migrationContentId({
            kind: "redefine",
            id: role.roleId,
            content: role,
          }),
          role,
          actor: ACTOR,
        }),
    });
  }

  /**
   * The check, over the pass's one projection read (ADR-110: the migration
   * does not wait). What that read cannot see is `outstanding` — facts this pass stated, and
   * revocations it sent; a later pass sees them folded.
   */
  private check({
    organizationId,
    expected,
    heads,
  }: {
    organizationId: string;
    expected: ExpectedFacts;
    heads: HeadState;
  }): { outstanding: string[]; diffs: AuthzEngineDiff[] } {
    const grants = checkGrantHeads({
      expected,
      heads,
    });
    const roles = checkRoleHeads({ expected, heads });
    const resources = checkResourceHeads({
      organizationId,
      expected,
      heads,
    });
    return {
      outstanding: [
        ...grants.outstanding,
        ...roles.outstanding,
        ...resources.outstanding,
      ].toSorted(),
      diffs: [...grants.diffs, ...roles.diffs, ...resources.diffs],
    };
  }

  /** Bounded fan-out, paced and aborted between chunks — the runner will not
   *  interrupt an in-flight send, so the boundary is the chunk. */
  private async each<T>({
    items,
    sends,
    send,
  }: {
    items: readonly T[];
    sends: SendPacing;
    send: (item: T) => Promise<void>;
  }): Promise<void> {
    for (let i = 0; i < items.length; i += SEND_CONCURRENCY) {
      const chunk = items.slice(i, i + SEND_CONCURRENCY);
      await sends.beforeChunk({ size: chunk.length });
      if (sends.signal?.aborted) {
        throw new Error("authz-engine migration aborted; organization parked for retry");
      }
      await Promise.all(chunk.map(send));
    }
  }
}

/**
 * A command id derived from the fact's identity AND its content. Identity alone is not
 * enough: the event store dedupes on the idempotency key, so a legacy row edited between
 * two passes would restate under the first pass's key and be silently swallowed.
 */
function migrationContentId({
  kind,
  id,
  content,
}: {
  kind: string;
  id: string;
  content: unknown;
}): string {
  const digest = createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);
  return `authz-engine:${kind}:${id}:${digest}`;
}

/** Whether one binding row covers one user — named directly, or held
 *  through a group the user belongs to. */
type BindingCoverage = (args: { row: BoundPrincipal; userId: string }) => boolean;

/**
 * The coverage predicate, built once per organization from its group memberships.
 */
class AuthzBindingCoverageMapper {
  static create({
    groupMemberships,
  }: {
    groupMemberships: { userId: string; groupId: string }[];
  }): BindingCoverage {
    const groupsByUser = new Map<string, Set<string>>();
    for (const membership of groupMemberships) {
      const groups = groupsByUser.get(membership.userId) ?? new Set<string>();
      groups.add(membership.groupId);
      groupsByUser.set(membership.userId, groups);
    }
    return ({ row, userId }) => {
      if (row.userId === userId) return true;
      return row.groupId !== null && (groupsByUser.get(userId)?.has(row.groupId) ?? false);
    };
  }
}

type ExpectedShareLink = { row: ShareLinkFactRow; fact: GrantFact };

type ExpectedFacts = {
  roles: RoleFact[];
  bindingFacts: GrantFact[];
  teamFacts: GrantFact[];
  organizationFacts: GrantFact[];
  credentialFacts: GrantFact[];
  shareLinks: ExpectedShareLink[];
  /** Every non-resource fact, for the proof's walk. */
  nonResourceFacts: GrantFact[];
  /** Every expected id, resource included, for the deny sweep. */
  grantIds: Set<string>;
  /** Ids of legacy rows the migration READ but chose not to express (a
   *  binding naming no principal). Legacy still HAS these rows, so the
   *  deny sweep must not treat an earlier import of one as stale. */
  retainedGrantIds: Set<string>;
};

/** Whom a binding names, in either vocabulary. */
type BoundPrincipal = Pick<LegacyBindingRow, "userId" | "groupId">;

/** The users and groups a live grant written outside this migration already names. */
function ledgerHoldersOf(rows: readonly GrantHeadRow[]): BoundPrincipal[] {
  return rows
    .filter((row) => !row.revoked && !isMigrationOwnedSource(row.source))
    .flatMap((row): BoundPrincipal[] => {
      if (row.principalType === "USER") return [{ userId: row.principalId, groupId: null }];
      if (row.principalType === "GROUP") return [{ userId: null, groupId: row.principalId }];
      return [];
    });
}

function assemble({
  organizationId,
  inventory,
  ledgerHolders,
  storedGrantIds,
  roleHeads,
}: {
  organizationId: string;
  ledgerHolders: readonly BoundPrincipal[];
  storedGrantIds: ReadonlySet<string>;
  roleHeads: readonly RoleHeadRow[];
  inventory: {
    organizationCreatedAtMs: number | null;
    roleRows: LegacyRoleRow[];
    bindingRows: LegacyBindingRow[];
    members: OrganizationMemberFact[];
    teamRows: LegacyTeamRow[];
    shareLinkRows: ShareLinkFactRow[];
    externalMembers: ExternalMemberFact[];
    credentials: ProjectCredentialFact[];
    groupMemberships: { userId: string; groupId: string }[];
  };
}): ExpectedFacts {
  const roleHeadById = new Map(roleHeads.map((head) => [head.id, head]));
  const roles = inventory.roleRows
    .slice()
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map((row) => withStatedRight({ role: legacyRoleToFact(row), head: roleHeadById.get(row.id) }));
  const bindingFacts = stampUserFacts(
    inventory.bindingRows
      .slice()
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .flatMap((row) => {
        const addressee = bindingAddressee(row);
        return addressee.kind === "principal"
          ? [bindingToFact({ row, principal: addressee.principal })]
          : [];
      }),
    inventory.members,
  );
  // One coverage predicate for both suppression rules below: a user is
  // "already bound" identically whether the binding names them or a group
  // they belong to, and the two rules must never disagree about that.
  const covers = AuthzBindingCoverageMapper.create({
    groupMemberships: inventory.groupMemberships,
  });
  const teamFacts = stampUserFacts(
    teamMembershipFacts({
      organizationId,
      teamRows: inventory.teamRows,
      bindingRows: inventory.bindingRows,
      covers,
      storedGrantIds,
    }),
    inventory.members,
  );
  const organizationFacts = stampUserFacts(
    organizationLevelFacts({
      organizationId,
      members: inventory.members,
      externalMembers: inventory.externalMembers,
      boundPrincipals: [...inventory.bindingRows, ...ledgerHolders],
      covers,
      organizationCreatedAtMs: inventory.organizationCreatedAtMs,
      storedGrantIds,
    }),
    inventory.members,
  );
  const credentialFacts = inventory.credentials
    .slice()
    .toSorted((a, b) => a.projectId.localeCompare(b.projectId))
    .map((credential) => credentialToFact({ organizationId, credential, storedGrantIds }));
  const shareLinks = sortedShareLinkRows(inventory.shareLinkRows).map((row): ExpectedShareLink => ({
    row,
    fact: shareLinkToFact({ organizationId, row }),
  }));

  const nonResourceFacts = [
    ...bindingFacts,
    ...teamFacts,
    ...organizationFacts,
    ...credentialFacts,
  ];
  return {
    roles,
    bindingFacts,
    teamFacts,
    organizationFacts,
    credentialFacts,
    shareLinks,
    nonResourceFacts,
    grantIds: new Set([
      ...nonResourceFacts.map((fact) => fact.grantId),
      ...shareLinks.map((link) => link.row.id),
    ]),
    retainedGrantIds: new Set(
      inventory.bindingRows
        .filter((row) => bindingAddressee(row).kind === "unaddressed")
        .map((row) => row.id),
    ),
  };
}

/**
 * A CustomRole as the ledger defines it, adopting the row's own id. The
 * stored permissions column is jsonb: anything that is not an array of
 * strings imports as the empty list, which grants nothing.
 */
function legacyRoleToFact(row: LegacyRoleRow): RoleFact {
  const fact: RoleFact = {
    roleId: row.id,
    name: row.name,
    permissions: permissionStrings(row.permissions),
    kind: row.kind === "system_api_key" ? "system_api_key" : "custom",
    occurredAtMs: row.createdAtMs,
  };
  if (row.description !== null) fact.description = row.description;
  return fact;
}

/**
 * A role stated before keeps the right to look inside personal projects as it was stated, whatever
 * its old row says: the right is set when a role is created (ADR-272). The rest follows the row.
 */
function withStatedRight({
  role,
  head,
}: {
  role: RoleFact;
  head: RoleHeadRow | undefined;
}): RoleFact {
  if (!head) return role;
  const isCarried = carriesViewerRight(head.permissions);
  if (isCarried === carriesViewerRight(role.permissions)) return role;
  const others = role.permissions.filter((each) => each !== PERSONAL_PROJECTS_VIEW_PERMISSION);
  return {
    ...role,
    permissions: isCarried ? [...others, PERSONAL_PROJECTS_VIEW_PERMISSION] : others,
  };
}

function permissionStrings(stored: unknown): string[] {
  return Array.isArray(stored)
    ? stored.filter((entry): entry is string => typeof entry === "string" && entry !== "")
    : [];
}

/**
 * Stamp imported USER facts with the membership lifetime in the inventory.
 * Disabled seats keep the stamp so replay survives re-enable; a user with
 * no current membership drops the fact fail-closed.
 */
function stampUserFacts(facts: GrantFact[], members: OrganizationMemberFact[]): GrantFact[] {
  const stamps = new Map(members.map((member) => [member.userId, member.membershipStamp]));
  return facts.flatMap((fact) => {
    if (fact.principal.type !== "user" || fact.scope.type === "RESOURCE") return [fact];
    const membershipStamp = fact.principal.id ? stamps.get(fact.principal.id) : undefined;
    return membershipStamp === undefined ? [] : [{ ...fact, membershipStamp }];
  });
}

/**
 * A RoleBinding as the ledger attaches it. The grant id IS the row id. A row naming no
 * principal cannot be expressed as a grant and is skipped; the proof does not expect it
 * either, so it holds nothing up.
 */
function bindingToFact({
  row,
  principal,
}: {
  row: LegacyBindingRow;
  principal: LedgerPrincipal;
}): GrantFact {
  const fact: GrantFact = {
    grantId: row.id,
    principal,
    roleKey:
      row.customRoleId === null ? roleKeyForTeamRole(row.role) : `custom:${row.customRoleId}`,
    scope: { type: row.scopeType, id: row.scopeId },
    source: "migration",
    occurredAtMs: row.createdAtMs,
  };
  if (row.customRoleId !== null) fact.legacyRole = row.role;
  return fact;
}

type BindingAddressee = { kind: "principal"; principal: LedgerPrincipal } | { kind: "unaddressed" };

function bindingAddressee(row: LegacyBindingRow): BindingAddressee {
  if (row.userId !== null)
    return { kind: "principal", principal: { type: "user", id: row.userId } };
  if (row.groupId !== null) {
    return { kind: "principal", principal: { type: "group", id: row.groupId } };
  }
  if (row.apiKeyId !== null) {
    return { kind: "principal", principal: { type: "apiKey", id: row.apiKeyId } };
  }
  return { kind: "unaddressed" };
}

/**
 * Team memberships stated DIRECTLY (ADR-110), never promoted into binding
 * rows first — and only where the legacy resolver actually grants from them. Its
 * predicate, mirrored exactly:
 */
function teamMembershipFacts({
  organizationId,
  teamRows,
  bindingRows,
  covers,
  storedGrantIds,
}: {
  organizationId: string;
  teamRows: LegacyTeamRow[];
  bindingRows: LegacyBindingRow[];
  covers: BindingCoverage;
  storedGrantIds: ReadonlySet<string>;
}): GrantFact[] {
  const suppressed = ({ userId, teamId }: { userId: string; teamId: string }) =>
    bindingRows.some((row) => {
      const inPlay =
        (row.scopeType === "ORGANIZATION" && row.scopeId === organizationId) ||
        (row.scopeType === "TEAM" && row.scopeId === teamId);
      return inPlay && covers({ row, userId });
    });
  return teamRows
    .slice()
    .toSorted((a, b) => a.teamId.localeCompare(b.teamId) || a.userId.localeCompare(b.userId))
    .flatMap((row) => {
      if (row.role === "CUSTOM") return [];
      if (suppressed(row)) return [];
      const principal = { type: "user" as const, id: row.userId };
      const scope = { type: "TEAM" as const, id: row.teamId };
      return [
        {
          grantId: AuthzGrantIdentityService.deriveGrantId({
            organizationId,
            principal,
            scope,
            occurredAtMs: row.createdAtMs,
            storedGrantIds,
          }),
          principal,
          roleKey: roleKeyForTeamRole(row.role),
          scope,
          source: "migration" as const,
          occurredAtMs: row.createdAtMs,
        },
      ];
    });
}

/**
 * The facts the legacy schema inferred instead of storing.
 */
function organizationLevelFacts({
  organizationId,
  members,
  externalMembers,
  boundPrincipals,
  covers,
  organizationCreatedAtMs,
  storedGrantIds,
}: {
  organizationId: string;
  members: OrganizationMemberFact[];
  externalMembers: ExternalMemberFact[];
  boundPrincipals: readonly BoundPrincipal[];
  covers: BindingCoverage;
  organizationCreatedAtMs: number | null;
  storedGrantIds: ReadonlySet<string>;
}): GrantFact[] {
  const scope = { type: "ORGANIZATION" as const, id: organizationId };
  const facts: GrantFact[] = [];

  if (organizationCreatedAtMs !== null) {
    const principal = { type: "organization" as const, id: organizationId };
    facts.push({
      grantId: AuthzGrantIdentityService.deriveGrantId({
        organizationId,
        principal,
        scope,
        occurredAtMs: organizationCreatedAtMs,
        storedGrantIds,
      }),
      principal,
      roleKey: "member",
      scope,
      source: "migration",
      occurredAtMs: organizationCreatedAtMs,
    });
  }

  for (const member of members.slice().toSorted((a, b) => a.userId.localeCompare(b.userId))) {
    // A new organization's founder is disabled until their own grants land, so the fallback
    // waits for the seat: once it is enabled, the heads read after it hold those grants.
    if (member.role !== "ADMIN" || member.disabled) continue;
    // "No binding anywhere" reads group-held bindings and the ledger's own grants too.
    if (boundPrincipals.some((row) => covers({ row, userId: member.userId }))) continue;
    const principal = { type: "user" as const, id: member.userId };
    facts.push({
      grantId: AuthzGrantIdentityService.deriveGrantId({
        organizationId,
        principal,
        scope,
        occurredAtMs: member.createdAtMs,
        storedGrantIds,
      }),
      principal,
      roleKey: "legacy-admin",
      scope,
      source: "migration",
      occurredAtMs: member.createdAtMs,
    });
  }

  for (const member of externalMembers
    .slice()
    .toSorted((a, b) => a.userId.localeCompare(b.userId))) {
    const principal = { type: "user" as const, id: member.userId };
    facts.push({
      grantId: AuthzGrantIdentityService.deriveGrantId({
        organizationId,
        principal,
        scope,
        occurredAtMs: member.createdAtMs,
        storedGrantIds,
      }),
      principal,
      roleKey: "lite-member",
      scope,
      source: "migration",
      occurredAtMs: member.createdAtMs,
    });
  }
  return facts;
}

/** The legacy per-project credential (`Project.apiKey`): the PROJECT itself
 *  is the principal — that key authenticates as the project and names no
 *  user or key row at all. */
function credentialToFact({
  organizationId,
  credential,
  storedGrantIds,
}: {
  organizationId: string;
  credential: ProjectCredentialFact;
  storedGrantIds: ReadonlySet<string>;
}): GrantFact {
  const principal = { type: "project" as const, id: credential.projectId };
  const scope = { type: "PROJECT" as const, id: credential.projectId };
  return {
    grantId: AuthzGrantIdentityService.deriveGrantId({
      organizationId,
      principal,
      scope,
      occurredAtMs: credential.createdAtMs,
      storedGrantIds,
    }),
    principal,
    roleKey: "admin",
    scope,
    source: "migration",
    occurredAtMs: credential.createdAtMs,
  };
}

function sortedShareLinkRows(rows: readonly ShareLinkFactRow[]): ShareLinkFactRow[] {
  return rows.toSorted((a, b) => a.id.localeCompare(b.id));
}

/** A share link as the ledger attaches it, adopting the row's own id so the
 *  token a customer already circulated keeps resolving to it. Resource facts
 *  carry no role: their single permission is in the terms. */
function shareLinkToFact({
  organizationId,
  row,
}: {
  organizationId: string;
  row: ShareLinkFactRow;
}): GrantFact {
  const resource: NonNullable<GrantFact["resource"]> = {
    kind: row.resourceType === "THREAD" ? "thread" : "trace",
    projectId: row.projectId,
    token: row.token,
    permission: SHARE_LINK_PERMISSION,
  };
  if (row.userId !== null) resource.createdByUserId = row.userId;
  if (row.expiresAtMs !== null) resource.expiresAtMs = row.expiresAtMs;
  if (row.maxViews !== null) resource.maxViews = row.maxViews;
  return {
    grantId: row.id,
    principal: shareVisibilityAudience({
      visibility: row.visibility,
      organizationId,
      projectId: row.projectId,
    }),
    roleKey: null,
    scope: { type: "RESOURCE", id: row.resourceId },
    resource,
    source: "migration",
    occurredAtMs: row.createdAtMs,
  };
}

/** One named disagreement between a head and the legacy row it mirrors.
 *  Missing and extra rows are not diffs: they are `outstanding` — the fold
 *  has not caught up with what this pass stated or revoked. */
type AuthzEngineDiff = {
  kind: "grant_revoked" | "grant_changed" | "role_deleted" | "role_changed" | "resource_changed";
  id: string;
  field?: string;
  expected?: string | null;
  actual?: string | null;
};

type HeadState = {
  grantRows: GrantHeadRow[];
  roleHeads: RoleHeadRow[];
  resourceRows: ResourceGrantRow[];
};

type CheckResult = { outstanding: string[]; diffs: AuthzEngineDiff[] };

function checkGrantHeads({
  expected,
  heads,
}: {
  expected: ExpectedFacts;
  heads: HeadState;
}): CheckResult {
  const outstanding: string[] = [];
  const diffs: AuthzEngineDiff[] = [];
  const headById = new Map(heads.grantRows.map((row) => [row.id, row]));
  for (const fact of expected.nonResourceFacts) {
    const head = headById.get(fact.grantId);
    if (!head) {
      outstanding.push(fact.grantId);
      continue;
    }
    if (head.revoked) {
      diffs.push({ kind: "grant_revoked", id: fact.grantId });
      continue;
    }
    diffs.push(...grantDiffs({ fact, head }));
  }
  // Stale rows revoked this pass, not yet folded: outstanding, never a diff.
  // The guard matches the sweep's exactly, `retainedGrantIds` included — a
  // row the sweep deliberately did NOT revoke is never going to disappear
  // from the head, so counting it outstanding would hold the organization
  // for a condition no later pass can clear.
  outstanding.push(
    ...heads.grantRows
      .filter(
        (row) =>
          !row.revoked &&
          isMigrationOwnedSource(row.source) &&
          !expected.grantIds.has(row.id) &&
          !expected.retainedGrantIds.has(row.id),
      )
      .map((row) => row.id),
  );
  return { outstanding, diffs };
}

function checkRoleHeads({
  expected,
  heads,
}: {
  expected: ExpectedFacts;
  heads: HeadState;
}): CheckResult {
  const outstanding: string[] = [];
  const diffs: AuthzEngineDiff[] = [];
  const headById = new Map(heads.roleHeads.map((head) => [head.id, head]));
  const expectedRoleIds = new Set(expected.roles.map((role) => role.roleId));
  for (const role of expected.roles) {
    const head = headById.get(role.roleId);
    if (!head) {
      outstanding.push(role.roleId);
      continue;
    }
    // A buried head whose legacy row exists again. The projection keeps
    // the role tombstoned — `role.upsert` leaves `deletedAt` alone — so
    // comparing only the ordinary fields called it converged and finalized
    // an organization whose role the engine still refuses. Named, never
    // restored: repair is the operator's.
    if (head.deleted) {
      diffs.push({ kind: "role_deleted", id: role.roleId });
      continue;
    }
    diffs.push(...roleDiffs({ role, head }));
  }
  for (const head of heads.roleHeads) {
    // A buried head with no legacy row is a deletion this migration
    // already made, folded. Counting it outstanding held the organization
    // on a condition no later pass could clear.
    if (!head.deleted && !expectedRoleIds.has(head.id)) {
      outstanding.push(head.id);
    }
  }
  return { outstanding, diffs };
}

function checkResourceHeads({
  organizationId,
  expected,
  heads,
}: {
  organizationId: string;
  expected: ExpectedFacts;
  heads: HeadState;
}): CheckResult {
  const outstanding: string[] = [];
  const diffs: AuthzEngineDiff[] = [];
  const headById = new Map(heads.resourceRows.map((row) => [row.grantId, row]));
  const expectedLinkIds = new Set(expected.shareLinks.map((link) => link.row.id));
  for (const link of expected.shareLinks) {
    const head = headById.get(link.row.id);
    if (!head) {
      outstanding.push(link.row.id);
      continue;
    }
    const result = resourceDiffs({ organizationId, link, head });
    outstanding.push(...result.outstanding);
    diffs.push(...result.diffs);
  }
  for (const row of heads.resourceRows) {
    // Only rows the migration owns: a live-write row (a ledger-first share
    // whose compat write was stepped over) is not this migration's to hold
    // an organization on, and never its to revoke.
    if (isMigrationOwnedSource(row.source) && !expectedLinkIds.has(row.grantId)) {
      outstanding.push(row.grantId);
    }
  }
  return { outstanding, diffs };
}

/**
 * What a pass has to state: the facts the heads do not already carry. Every skip is the
 * check's own predicate read backwards — a fact the check would call converged is one the
 * ledger already holds — so what a pass skips can never change what it reports.
 */
function unstated({
  organizationId,
  expected,
  heads,
}: {
  organizationId: string;
  expected: ExpectedFacts;
  heads: HeadState;
}): { roles: RoleFact[]; grants: GrantFact[] } {
  const roleHeadById = new Map(heads.roleHeads.map((head) => [head.id, head]));
  const roles = expected.roles.filter((role) => {
    const head = roleHeadById.get(role.roleId);
    return !head || roleDrifted({ role, head });
  });

  const grantHeadById = new Map(heads.grantRows.map((row) => [row.id, row]));
  const grants = expected.nonResourceFacts.filter((fact) => {
    const head = grantHeadById.get(fact.grantId);
    if (!head) return true;
    return head.revoked || grantDiffs({ fact, head }).length > 0;
  });

  const resourceHeadById = new Map(heads.resourceRows.map((row) => [row.grantId, row]));
  const shareLinks = expected.shareLinks.filter((link) => {
    const head = resourceHeadById.get(link.row.id);
    if (!head) return true;
    return resourceDiffs({ organizationId, link, head }).diffs.length > 0;
  });

  return { roles, grants: [...grants, ...shareLinks.map((link) => link.fact)] };
}

function roleDrifted({ role, head }: { role: RoleFact; head: RoleHeadRow }): boolean {
  return (
    head.name !== role.name ||
    (head.description ?? null) !== (role.description ?? null) ||
    permissionStrings(head.permissions).join(",") !== role.permissions.join(",") ||
    (head.kind === "system_api_key" ? "system_api_key" : "custom") !== role.kind
  );
}

/** Field equality for one stated fact against its head row — against what
 *  the migration SAID, since that is what the head is supposed to hold. */
function grantDiffs({ fact, head }: { fact: GrantFact; head: GrantHeadRow }): AuthzEngineDiff[] {
  const compared: [string, string | null, string | null][] = [
    ["principalType", PRINCIPAL_TO_DB[fact.principal.type], head.principalType],
    ["principalId", fact.principal.id, head.principalId],
    ["roleKey", fact.roleKey, head.roleKey],
    ["legacyRole", fact.legacyRole ?? null, head.legacyRole],
    ["scopeType", fact.scope.type, head.scopeType],
    ["scopeId", fact.scope.id, head.scopeId],
  ];
  return compared.flatMap(([field, expected, actual]) =>
    expected === actual
      ? []
      : [
          {
            kind: "grant_changed" as const,
            id: fact.grantId,
            field,
            expected,
            actual,
          },
        ],
  );
}

function roleDiffs({ role, head }: { role: RoleFact; head: RoleHeadRow }): AuthzEngineDiff[] {
  const compared: [string, string | null, string | null][] = [
    ["name", role.name, head.name],
    ["description", role.description ?? null, head.description],
    ["permissions", role.permissions.join(","), permissionStrings(head.permissions).join(",")],
    ["kind", role.kind, head.kind === "system_api_key" ? "system_api_key" : "custom"],
  ];
  return compared.flatMap(([field, expected, actual]) =>
    expected === actual
      ? []
      : [
          {
            kind: "role_changed" as const,
            id: role.roleId,
            field,
            expected,
            actual,
          },
        ],
  );
}

/**
 * Field equality for one imported link against its RESOURCE head row, and the id when its
 * head lags. The stored spellings differ (the head keeps the database's uppercase), so the
 * comparison is against what the import said, mapped to that spelling.
 */
function resourceDiffs({
  organizationId,
  link,
  head,
}: {
  organizationId: string;
  link: ExpectedShareLink;
  head: ResourceGrantRow;
}): CheckResult {
  const { row } = link;
  const principal = shareVisibilityAudience({
    visibility: row.visibility,
    organizationId,
    projectId: row.projectId,
  });
  const compared: [string, string | null, string | null][] = [
    [
      "token",
      row.token === null ? null : tokenFingerprint(row.token),
      head.token === null ? null : tokenFingerprint(head.token),
    ],
    ["kind", row.resourceType, (head.resourceKind ?? "").toUpperCase() || null],
    ["resourceId", row.resourceId, head.resourceId],
    ["projectId", row.projectId, head.projectId],
    ["principalType", PRINCIPAL_TO_DB[principal.type], head.principalType],
    ["principalId", principal.id, head.principalId],
    ["expiresAt", row.expiresAtMs?.toString() ?? null, head.expiresAtMs?.toString() ?? null],
    ["maxViews", row.maxViews?.toString() ?? null, head.maxViews?.toString() ?? null],
  ];
  if (head.viewCount > row.viewCount) {
    compared.push(["viewCount", String(row.viewCount), String(head.viewCount)]);
  }
  return {
    outstanding: head.viewCount < row.viewCount ? [row.id] : [],
    diffs: compared.flatMap(([field, expected, actual]) =>
      expected === actual
        ? []
        : [
            {
              kind: "resource_changed" as const,
              id: row.id,
              field,
              expected,
              actual,
            },
          ],
    ),
  };
}

function tokenFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 12);
}
