/** "Acme": Olive's personal project, the shared "Shop", Adam, an admin, and Ben, a member. */
import type { AuditLogApi, AuditLogHistoryEntry } from "@langwatch/audit-log-contract";
import type { AuthzAccessBinding, AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { frozenAt } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, toDate } from "@langwatch/time";

import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import { AutomationOwnerHoldService } from "../../services/automation-owner-hold.service.ts";

export const OLIVE = "user-olive";
export const ADAM = "user-adam";
export const BEN = "user-ben";
export const OLIVES_EMAIL = "olive@acme.test";
export const OLIVES_PROJECT = "project-1";
export const SHOP = "project-shop";
const OLIVES_TEAM = "team-olive";
export const OLIVES_KEY = "key-olive";

const at = (minute: number) =>
  toDate(Temporal.Instant.from("2026-06-01T00:00:00Z").add({ minutes: minute }));

/** One audited save, newest first in a list by its minute. */
export function auditedBy({
  userId,
  action = "automation.upsert",
  minute = 0,
}: {
  userId: string;
  action?: string;
  minute?: number;
}): AuditLogHistoryEntry {
  return { id: `audit-${minute}`, userId, action, createdAt: at(minute), args: {} };
}

/** One grant, on Olive's project unless it says otherwise. */
export function grantTo(overrides: Partial<AuthzAccessBinding>): AuthzAccessBinding {
  return {
    id: "binding",
    organizationId: "acme",
    userId: null,
    groupId: null,
    apiKeyId: null,
    role: "MEMBER",
    customRoleId: null,
    scopeType: "PROJECT",
    scopeId: OLIVES_PROJECT,
    createdAt: at(0),
    user: null,
    group: null,
    apiKey: null,
    customRole: null,
    ...overrides,
  };
}

export function ownerHoldWorld({ isOpen = false }: { isOpen?: boolean } = {}) {
  const state = {
    isOpen,
    failure: undefined as Error | undefined,
    /** What the audit log holds, by the id asked about. */
    history: new Map<string, AuditLogHistoryEntry[]>(),
    /** What the audit log holds of everybody but Olive, in her whole project. */
    savesByOthers: [] as AuditLogHistoryEntry[],
    grants: [
      grantTo({ userId: OLIVE, scopeType: "TEAM", scopeId: OLIVES_TEAM }),
      grantTo({ apiKeyId: OLIVES_KEY }),
    ],
    asked: [] as string[],
    auditQueries: [] as Parameters<AuditLogApi["listEntityHistory"]>[0][],
  };
  const clock = frozenAt();
  const triggers = MemoryTriggerRepository.create(MemoryAutomationStore.create());
  const holds = AutomationOwnerHoldService.create({
    authorization: createApiFixture<AuthzApi>({
      findClosedPersonalProjects: async ({ asker, projectIds }) => {
        state.asked.push(asker.type === "user" ? asker.id : asker.type);
        if (state.failure) throw state.failure;
        const looksInside =
          asker.type === "user" && (asker.id === OLIVE || (asker.id === ADAM && state.isOpen));
        return new Set(projectIds.filter((id) => id === OLIVES_PROJECT && !looksInside));
      },
      getScope: async () => ({
        type: "project",
        id: OLIVES_PROJECT,
        teamId: OLIVES_TEAM,
        organizationId: "acme",
      }),
      listScopeBindings: async ({ scopeType, scopeIds }) =>
        state.grants.filter(
          (grant) => grant.scopeType === scopeType && scopeIds.includes(grant.scopeId),
        ),
      passesOwnerOnlyRule: async ({ asker }) =>
        asker !== null &&
        asker.type !== "anonymous" &&
        (asker.id === OLIVE || asker.id === OLIVES_KEY),
      listOrganizationBindings: async ({ organizationId }) => [
        grantTo({
          organizationId,
          userId: OLIVE,
          scopeType: "ORGANIZATION",
          scopeId: organizationId,
          user: { id: OLIVE, name: "Olive", email: OLIVES_EMAIL, image: null },
        }),
      ],
    }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => "acme",
      findPersonalWorkspaceOwner: async () => ({ ownerUserId: OLIVE }),
    }),
    auditLog: createApiFixture<AuditLogApi>({
      listEntityHistory: async (input) => {
        state.auditQueries.push(input);
        if (input.entityId === undefined) return state.savesByOthers;
        return state.history.get(input.entityId) ?? [];
      },
    }),
    triggers,
    clock,
  });
  return { state, clock, triggers, holds };
}
