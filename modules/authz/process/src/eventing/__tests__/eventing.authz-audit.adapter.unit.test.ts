import { SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  AUTHZ_GRANTS_EVENT_VERSION_LATEST,
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_EVENT_SOURCES,
  GRANT_REVOKED_EVENT_TYPE,
  GRANT_ROLE_CHANGED_EVENT_TYPE,
  GRANT_SOURCE_BRAID,
  PROJECT_READER_ROLE_KEY,
  ROLE_DEFINED_EVENT_TYPE,
} from "@langwatch/authz-contract";
import { createTenantId } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  AuthzAuditTrailRepository,
  type AuthzAuditRow,
} from "../../repositories/authz-audit-trail.repository.ts";
import type { LedgerBraidRow } from "../../repositories/authz-ledger-read.repository.ts";
import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzLedgerReadRepository } from "../../repositories/memory/memory.authz-ledger-read.repository.ts";
import type { AuthzGrantsEvent } from "../authz-grant.events.ts";
import { EventingAuthzAuditAdapter } from "../authz-grant.subscriber.ts";

const TENANT_ID = "org_acme";
const OCCURRED_AT = 1_700_000_000_000;
const USER_ACTOR = { type: "user" as const, id: "user_admin" };

class RecordingAuditTrailStore extends AuthzAuditTrailRepository {
  readonly attempts: AuthzAuditRow[] = [];
  readonly rows = new Map<string, AuthzAuditRow>();

  async insert(row: AuthzAuditRow): Promise<void> {
    this.attempts.push(row);
    if (!this.rows.has(row.id)) this.rows.set(row.id, row);
  }
}

type AuthzGrantsEventBody = AuthzGrantsEvent extends infer E
  ? E extends AuthzGrantsEvent
    ? Pick<E, "type" | "data">
    : never
  : never;

function event(body: AuthzGrantsEventBody, aggregateId: string, id = "evt_2Zk"): AuthzGrantsEvent {
  return {
    id,
    aggregateId,
    aggregateType: "authz_grant",
    tenantId: createTenantId(TENANT_ID),
    createdAt: OCCURRED_AT + 1_000,
    occurredAt: OCCURRED_AT,
    version: AUTHZ_GRANTS_EVENT_VERSION_LATEST,
    ...body,
  };
}

function attached(overrides: Record<string, unknown> = {}): AuthzGrantsEvent {
  return event(
    {
      type: GRANT_ATTACHED_EVENT_TYPE,
      data: {
        grantId: "grant_1",
        principal: { type: "user", id: "user_alice" },
        roleKey: "member",
        scope: { type: "TEAM", id: "team_1" },
        source: "grants-service",
        actor: USER_ACTOR,
        ...overrides,
      },
    },
    "grant_1",
  );
}

function roleDefined(
  actor: { type: "user" | "system"; id: string | null } = USER_ACTOR,
): AuthzGrantsEvent {
  return event(
    {
      type: ROLE_DEFINED_EVENT_TYPE,
      data: {
        roleId: "role_1",
        name: "Auditor",
        permissions: ["traces:view"],
        kind: "custom",
        actor,
      },
    },
    "role_1",
  );
}

describe("EventingAuthzAuditAdapter", () => {
  /** @scenario "A grant a person made is recorded in the audit trail" */
  it("writes one row in the AuditLog shape", async () => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });

    await adapter.handler(attached());

    expect(store.attempts).toHaveLength(1);
    expect(store.attempts[0]).toEqual({
      id: "authz-evt-evt_2Zk",
      createdAt: Temporal.Instant.fromEpochMilliseconds(OCCURRED_AT),
      userId: "user_admin",
      organizationId: TENANT_ID,
      action: "authz.grants.attach",
      metadata: {
        grantId: "grant_1",
        principal: { type: "user", id: "user_alice" },
        roleKey: "member",
        scope: { type: "TEAM", id: "team_1" },
        source: "grants-service",
      },
    });
  });

  /**
   * Driven from the vocabulary rather than from a list of the sources that
   * exist today: a source added to `GRANT_EVENT_SOURCES` and left out of the
   * skip list is a change a customer made, and it audits by default. A new
   * one that ought to be skipped has to say so.
   * @scenario "A grant an automated surface made still reaches the audit trail"
   */
  it.each(
    GRANT_EVENT_SOURCES.filter((source) => !["migration", "read-through-mint"].includes(source)),
  )("still writes a row for %s", async (source) => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });

    await adapter.handler(attached({ source }));

    expect(store.attempts).toHaveLength(1);
    expect(store.attempts[0]?.metadata).toMatchObject({ source });
  });

  /** @scenario "A fact delivered twice writes one audit row" */
  it("redelivers with one event-derived row identity and one stored row", async () => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });
    const redelivered = attached();

    await adapter.handler(redelivered);
    await adapter.handler(redelivered);

    expect(store.attempts).toHaveLength(2);
    expect(store.attempts[0]).toEqual(store.attempts[1]);
    expect(store.attempts[0]?.id).toBe("authz-evt-evt_2Zk");
    expect(store.rows.size).toBe(1);
  });

  /** @scenario "A grant write is recorded on the grants path" */
  it("uses tenantId for grant and role audit organizations", async () => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });

    await adapter.handler(attached());
    await adapter.handler(roleDefined());

    expect(store.attempts.map(({ organizationId }) => organizationId)).toEqual([
      TENANT_ID,
      TENANT_ID,
    ]);
    expect(store.attempts.map(({ organizationId }) => organizationId)).not.toContain("grant_1");
    expect(store.attempts.map(({ organizationId }) => organizationId)).not.toContain("role_1");
  });

  /** @scenario "Facts stated by the platform itself never reach the audit trail" */
  it("skips imported grant sources and both migration role actors", async () => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });

    for (const authzEvent of [
      attached({ source: "migration" }),
      attached({ source: "read-through-mint" }),
      roleDefined({ type: "system", id: "system:migration-runner" }),
      roleDefined({ type: "system", id: "system:authz-engine" }),
    ]) {
      expect(adapter.when(authzEvent)).toBe(false);
      await adapter.handler(authzEvent);
    }

    expect(store.attempts).toHaveLength(0);
  });

  /** `grant_revoked` carries no `source`, so what makes a revocation
   *  attributable is its actor plus its reason. Only the migration runner
   *  is filtered by actor — a directory sync's de-enroll is a change the
   *  customer's own directory made, and it belongs on their audit page.
   *  @scenario "A revocation names the surface that made it without a source of its own" */
  /** @scenario "Directory-sourced membership changes stay on the customer's audit page" */
  it("records the row, with the reason and no invented person", async () => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });

    await adapter.handler(
      event(
        {
          type: GRANT_REVOKED_EVENT_TYPE,
          data: {
            grantId: "grant_1",
            reason: "offboarded:user_dave",
            actor: { type: "system", id: SYSTEM_ACTORS.scim },
          },
        },
        "grant_1",
      ),
    );

    expect(store.attempts).toHaveLength(1);
    expect(store.attempts[0]?.action).toBe("authz.grants.revoke");
    expect(store.attempts[0]?.userId).toBeNull();
    expect(store.attempts[0]?.metadata).toEqual({
      grantId: "grant_1",
      reason: "offboarded:user_dave",
    });
  });

  it("allows only named metadata fields and never copies a resource token", async () => {
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({ store });

    await adapter.handler(
      attached({
        resource: {
          kind: "trace",
          projectId: "project_1",
          token: "secret-possession-token",
          permission: "traces:view",
        },
        somethingNew: "not-audited-by-default",
      }),
    );

    expect(store.attempts[0]?.metadata).toEqual({
      grantId: "grant_1",
      principal: { type: "user", id: "user_alice" },
      roleKey: "member",
      scope: { type: "TEAM", id: "team_1" },
      source: "grants-service",
    });
  });

  describe("when a braid is created, changed and removed", () => {
    /** @scenario "A braid's audit entries are filed under the braid and its owner project" */
    it("files every entry under the braid's grant and the owner, the change naming what it replaced", async () => {
      const { store, adapter } = braidAudit();

      await adapter.handler(
        sharedReadAttached({ grantId: "grant_v1", source: GRANT_SOURCE_BRAID }),
      );
      await adapter.handler(
        sharedReadAttached({
          grantId: "grant_v2",
          source: GRANT_SOURCE_BRAID,
          replacesGrantId: "grant_v1",
        }),
      );
      await adapter.handler(revoked({ grantId: "grant_v1", reason: "braid-changed" }));
      await adapter.handler(revoked({ grantId: "grant_v2", reason: "braid-removed" }));

      expect(
        store.attempts.map(({ action, projectId, targetKind, targetId }) => ({
          action,
          projectId,
          targetKind,
          targetId,
        })),
      ).toEqual([
        {
          action: "authz.grants.attach",
          projectId: OWNER,
          targetKind: "braid",
          targetId: "grant_v1",
        },
        {
          action: "authz.grants.attach",
          projectId: OWNER,
          targetKind: "braid",
          targetId: "grant_v2",
        },
        {
          action: "authz.grants.revoke",
          projectId: OWNER,
          targetKind: "braid",
          targetId: "grant_v1",
        },
        {
          action: "authz.grants.revoke",
          projectId: OWNER,
          targetKind: "braid",
          targetId: "grant_v2",
        },
      ]);
      expect(store.attempts[1]?.metadata).toMatchObject({ replacesGrantId: "grant_v1" });
      expect(store.attempts[3]?.metadata).toEqual({
        grantId: "grant_v2",
        reason: "braid-removed",
        principal: { type: "project", id: READER },
        scope: { type: "PROJECT", id: OWNER },
        condition: BRAID_CONDITION,
      });
    });
  });

  describe("when an ADR-177 shared read is attached and revoked", () => {
    /** @scenario "A shared read that is not a braid names no braid in the audit log" */
    it("writes its entries exactly as any other grant's, with no target", async () => {
      const { store, adapter } = braidAudit();

      await adapter.handler(
        sharedReadAttached({ grantId: "grant_shared", source: "aggregate-reconciler" }),
      );
      await adapter.handler(revoked({ grantId: "grant_shared", reason: "member-left" }));

      expect(store.attempts).toHaveLength(2);
      for (const row of store.attempts) {
        expect(row).not.toHaveProperty("targetKind");
        expect(row).not.toHaveProperty("targetId");
        expect(row).not.toHaveProperty("projectId");
      }
      expect(store.attempts[1]?.metadata).toEqual({
        grantId: "grant_shared",
        reason: "member-left",
      });
    });
  });
});

const READER = "proj_orchestrator";
const OWNER = "proj_specialists";
const BRAID_CONDITION = { type: "span", where: "" } as const;

/** The adapter over a projection holding the braid grants the events below attach. */
function braidAudit() {
  const store = new RecordingAuditTrailStore();
  const braidRows: LedgerBraidRow[] = ["grant_v1", "grant_v2"].map((grantId) => ({
    grantId,
    ownerProjectId: OWNER,
    readerProjectId: READER,
    condition: BRAID_CONDITION,
    expiresAt: null,
    createdByUserId: "user_ana",
    occurredAt: Temporal.Instant.fromEpochMilliseconds(OCCURRED_AT),
    revokedReason: null,
    isLive: true,
    replacesGrantId: grantId === "grant_v2" ? "grant_v1" : null,
    isReplaced: grantId === "grant_v1",
  }));
  const adapter = EventingAuthzAuditAdapter.create({
    store,
    braids: {
      findBraids: async ({ grantId }) => braidRows.filter((row) => row.grantId === grantId),
    },
  });
  return { store, adapter };
}

function sharedReadAttached({
  grantId,
  source,
  replacesGrantId,
}: {
  grantId: string;
  source: (typeof GRANT_EVENT_SOURCES)[number];
  replacesGrantId?: string;
}): AuthzGrantsEvent {
  return event(
    {
      type: GRANT_ATTACHED_EVENT_TYPE,
      data: {
        grantId,
        principal: { type: "project", id: READER },
        roleKey: PROJECT_READER_ROLE_KEY,
        scope: { type: "PROJECT", id: OWNER },
        condition:
          source === GRANT_SOURCE_BRAID
            ? BRAID_CONDITION
            : { type: "trace", from: "2026-10-01T00:00:00.000Z" },
        ...(replacesGrantId === undefined ? {} : { replacesGrantId }),
        source,
        actor: USER_ACTOR,
      },
    },
    grantId,
    `evt_attach_${grantId}`,
  );
}

function revoked({ grantId, reason }: { grantId: string; reason: string }): AuthzGrantsEvent {
  return event(
    { type: GRANT_REVOKED_EVENT_TYPE, data: { grantId, reason, actor: USER_ACTOR } },
    grantId,
    `evt_revoke_${grantId}`,
  );
}

describe("given two roles stamped by another server's clock just after their grant's events", () => {
  const OVERSEER = "custom:role_overseer";
  const READER = "custom:role_reader";

  /** The rows about the right to look inside personal projects one event leaves. */
  async function rightRowsAfter(happened: AuthzGrantsEvent, overseerName = "Overseer") {
    const memory = AuthzMemoryStore.create();
    const later = Temporal.Instant.fromEpochMilliseconds(OCCURRED_AT + 5);
    for (const { id, name, permissions } of [
      { id: "role_overseer", name: overseerName, permissions: ["personalProjects:view"] },
      { id: "role_reader", name: "Reader", permissions: ["traces:view"] },
    ]) {
      memory.roleHeads.push({
        id,
        organizationId: TENANT_ID,
        name,
        description: null,
        permissions,
        kind: "custom",
        occurredAt: later,
        deletedAt: null,
        updatedAt: later,
      });
    }
    const reads = MemoryAuthzLedgerReadRepository.create({ memory });
    const store = new RecordingAuditTrailStore();
    const adapter = EventingAuthzAuditAdapter.create({
      store,
      viewerRights: {
        findStoredGrant: async () => ({
          principalType: "USER",
          principalId: "user_vera",
          roleKey: OVERSEER,
          scopeType: "ORGANIZATION",
        }),
        findStoredRoles: (input) => reads.findStoredRoles(input),
        findApiKeyName: async () => null,
      },
    });
    await adapter.handler(happened);
    return store.attempts
      .filter(({ action }) => action.startsWith("personal_project."))
      .map(({ action, targetId, metadata }) => [
        action,
        targetId,
        metadata.roleId,
        metadata.roleName,
      ]);
  }

  const swapped = (from: string, to: string) =>
    event(
      {
        type: GRANT_ROLE_CHANGED_EVENT_TYPE,
        data: { grantId: "grant_1", from, to, actor: USER_ACTOR },
      },
      "grant_1",
    );
  const given = attached({
    principal: { type: "user", id: "user_vera" },
    roleKey: OVERSEER,
    scope: { type: "ORGANIZATION", id: TENANT_ID },
  });
  const revoked = event(
    { type: GRANT_REVOKED_EVENT_TYPE, data: { grantId: "grant_1", actor: USER_ACTOR } },
    "grant_1",
  );

  /** @scenario PP30e The clocks of two servers hide no row */
  it.each([
    { what: "a gift", happened: given, action: "right_given" },
    { what: "a revoke", happened: revoked, action: "right_taken" },
    { what: "a swap onto the right", happened: swapped(READER, OVERSEER), action: "right_given" },
    { what: "a swap off the right", happened: swapped(OVERSEER, READER), action: "right_taken" },
  ])("writes one row for $what", async ({ happened, action }) => {
    expect(await rightRowsAfter(happened)).toEqual([
      [`personal_project.${action}`, "user_vera", "role_overseer", "Overseer"],
    ]);
  });

  /** @scenario PP30 Giving and taking the right each leave a row */
  it("names a role renamed before the row is written by its new name and its own id", async () => {
    expect(await rightRowsAfter(given, "Support lead")).toEqual([
      ["personal_project.right_given", "user_vera", "role_overseer", "Support lead"],
    ]);
  });
});
