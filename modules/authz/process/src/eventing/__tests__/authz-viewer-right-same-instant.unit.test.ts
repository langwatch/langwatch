/**
 * A role edited in the very millisecond it is given or taken: the log keeps no order between the
 * two, so the audit row of the right is written when either order would call for one.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import {
  AUTHZ_GRANTS_EVENT_VERSION_LATEST,
  GRANT_ATTACHED_EVENT_TYPE,
  GRANT_REVOKED_EVENT_TYPE,
  GRANT_ROLE_CHANGED_EVENT_TYPE,
  ROLE_DEFINED_EVENT_TYPE,
} from "@langwatch/authz-contract";
import { createTenantId, type PriorEventsRead } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzAuditTrailRepository } from "../../repositories/memory/memory.authz-audit-trail.repository.ts";
import type { AuthzGrantsEvent } from "../authz-grant.events.ts";
import { EventingAuthzAuditAdapter } from "../authz-grant.subscriber.ts";

const ORG = "org_acme";
const AT = 1_700_000_000_000;
const ADAM = { type: "user" as const, id: "user_adam" };
const VERA = "user_vera";
const RIGHT = "personalProjects:view";
const PLAIN = "traces:view";

type EventBody = AuthzGrantsEvent extends infer E
  ? E extends AuthzGrantsEvent
    ? Pick<E, "type" | "data">
    : never
  : never;

function event({
  aggregateId,
  occurredAt = AT,
  ...body
}: EventBody & { aggregateId: string; occurredAt?: number }): AuthzGrantsEvent {
  return {
    id: `event_${aggregateId}_${occurredAt}`,
    aggregateId,
    aggregateType: "authz_grant",
    tenantId: createTenantId(ORG),
    createdAt: occurredAt,
    occurredAt,
    version: AUTHZ_GRANTS_EVENT_VERSION_LATEST,
    ...body,
  };
}

/** The role saved at that time, with these permissions. */
const saved = (roleId: string, occurredAt: number, permissions: string[]) =>
  event({
    type: ROLE_DEFINED_EVENT_TYPE,
    data: { roleId, name: roleId, permissions, kind: "custom", actor: ADAM },
    aggregateId: roleId,
    occurredAt,
  });

const given = event({
  type: GRANT_ATTACHED_EVENT_TYPE,
  data: {
    grantId: "grant_1",
    principal: { type: "user", id: VERA },
    roleKey: "custom:role_a",
    scope: { type: "ORGANIZATION", id: ORG },
    source: "grants-service",
    actor: ADAM,
  },
  aggregateId: "grant_1",
});
const revoked = event({
  type: GRANT_REVOKED_EVENT_TYPE,
  data: { grantId: "grant_1", actor: ADAM },
  aggregateId: "grant_1",
});
const swapped = event({
  type: GRANT_ROLE_CHANGED_EVENT_TYPE,
  data: { grantId: "grant_1", from: "custom:role_a", to: "custom:role_b", actor: ADAM },
  aggregateId: "grant_1",
});

/** What the audit trail says about the right after one event, over the roles' own history. */
async function rowsAfter(happened: AuthzGrantsEvent, history: AuthzGrantsEvent[]) {
  const memory = AuthzMemoryStore.create();
  const readEvents: PriorEventsRead = async ({ aggregateId, accepts }) => {
    const events: readonly unknown[] = history.filter((past) => past.aggregateId === aggregateId);
    return events.filter(accepts);
  };
  const audit = EventingAuthzAuditAdapter.create({
    store: MemoryAuthzAuditTrailRepository.create({ memory }),
    viewerRights: {
      findStoredGrant: async () => ({
        principalType: "USER",
        principalId: VERA,
        roleKey: "custom:role_a",
        scopeType: "ORGANIZATION",
      }),
      findStoredRoles: async ({ roleIds }) =>
        roleIds.map((id) => ({ id, name: id, permissions: [] })),
      findApiKeyName: async () => null,
    },
    findEventsRead: () => readEvents,
  });
  await audit.handler(happened);
  await audit.handler(happened);
  return memory.auditLogs
    .filter(({ action }) => action.startsWith("personal_project."))
    .map(({ action, metadata }) => [action, metadata.roleId]);
}

const GIVEN = ["personal_project.right_given", "role_a"];
const TAKEN = ["personal_project.right_taken", "role_a"];

describe("given a role saved in the very millisecond of a gift or a taking", () => {
  /** @scenario PP30e A role changed in the same moment hides no row */
  it.each([
    { what: "gift", happened: given, rows: [GIVEN] },
    { what: "taking", happened: revoked, rows: [TAKEN] },
  ])("writes the $what's row whether the save adds or removes the right", async (asked) => {
    const removed = [saved("role_a", AT - 1_000, [RIGHT]), saved("role_a", AT, [PLAIN])];
    const added = [saved("role_a", AT - 1_000, [PLAIN]), saved("role_a", AT, [RIGHT])];

    expect(await rowsAfter(asked.happened, removed)).toEqual(asked.rows);
    expect(await rowsAfter(asked.happened, added)).toEqual(asked.rows);
  });

  /** @scenario PP30e A role changed in the same moment hides no row */
  it("writes the taking of a swap onto a role that may have gained the right just then", async () => {
    const history = [
      saved("role_a", AT - 1_000, [RIGHT]),
      saved("role_b", AT - 1_000, [PLAIN]),
      saved("role_b", AT, [RIGHT]),
    ];

    expect(await rowsAfter(swapped, history)).toEqual([TAKEN]);
  });

  /** @scenario PP30e A role changed in the same moment hides no row */
  it("writes both rows of a swap when both roles were saved just then", async () => {
    const history = [
      saved("role_a", AT - 1_000, [RIGHT]),
      saved("role_a", AT, [PLAIN]),
      saved("role_b", AT - 1_000, [PLAIN]),
      saved("role_b", AT, [RIGHT]),
    ];

    expect(await rowsAfter(swapped, history)).toEqual([
      ["personal_project.right_given", "role_b"],
      TAKEN,
    ]);
  });
});

describe("given a role saved a millisecond after a gift or a taking", () => {
  /** @scenario PP30e A role changed in the same moment hides no row */
  it.each([
    { what: "gift", happened: given },
    { what: "taking", happened: revoked },
  ])("reads the role as it was at the $what", async ({ happened }) => {
    const history = [saved("role_a", AT - 1_000, [PLAIN]), saved("role_a", AT + 1, [RIGHT])];

    expect(await rowsAfter(happened, history)).toEqual([]);
  });
});
