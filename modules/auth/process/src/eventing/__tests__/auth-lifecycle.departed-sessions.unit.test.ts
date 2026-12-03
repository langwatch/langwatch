/**
 * @vitest-environment node
 * A member the organization module removed, and a person user erased, lose their sessions and the
 * copies Better Auth keeps (ADR-210). Spec: modules/auth/specs/retired-person-session.feature
 */
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import {
  ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
  ORGANIZATION_MEMBER_REMOVED_EVENT_VERSION,
  type OrganizationMemberRemovedEventData,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, toDate, type Instant } from "@langwatch/time";
import {
  USER_ERASED_EVENT_TYPE,
  USER_LIFECYCLE_EVENT_VERSION,
  type UserErasedEventData,
} from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { TestUserApi } from "../../app/__tests__/support/test-user-api.ts";
import type { AuthSessionCacheRepository } from "../../repositories/auth-session-cache.repository.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { signInSecurityFixture } from "../../services/__tests__/sign-in-security.fixture.ts";
import { BrowserSessionService } from "../../services/browser-session.service.ts";
import { AUTH_LIFECYCLE_PIPELINE_NAME } from "../auth-lifecycle.events.ts";
import { buildAuthLifecyclePipeline } from "../auth-lifecycle.pipeline.ts";

const NOW = Temporal.Instant.from("2026-12-03T09:00:00.000Z");
const INDEX_KEY = "better-auth:active-sessions-sam";
const TOKEN_KEY = "better-auth:token-sam";

/** Better Auth's cached copies of Sam's one session, as its secondary storage keeps them. */
class CachedCopies implements AuthSessionCacheRepository {
  readonly values = new Map<string, string>([
    [INDEX_KEY, JSON.stringify([{ token: "token-sam", expiresAt: Date.parse("2030-01-01") }])],
    [TOKEN_KEY, JSON.stringify({ session: { userId: "sam" } })],
  ]);

  async findValues({ key }: { key: string }): Promise<string[]> {
    const value = this.values.get(key);
    return value === undefined ? [] : [value];
  }

  async set({ key, value }: { key: string; value: string; ttlSeconds: number }): Promise<void> {
    this.values.set(key, value);
  }

  async delete({ key }: { key: string }): Promise<void> {
    this.values.delete(key);
  }
}

function world({ storedSession }: { storedSession: boolean }) {
  const now = (): Instant => NOW;
  const memory = MemoryAuthDatabase.create();
  if (storedSession) {
    memory.db.Session.push({
      id: "session-sam",
      userId: "sam",
      sessionToken: "token-sam",
      createdAt: toDate(NOW),
      updatedAt: toDate(NOW),
      lastSeenAt: toDate(NOW),
      expires: new Date("2030-01-01T00:00:00.000Z"),
    });
  }
  const cache = new CachedCopies();
  const sessions = BrowserSessionService.create({
    docsKeys: { revokeDocsSessionKeys: async () => ({ revoked: true as const }) },
    sessions: MemoryAuthSessionRepository.create({ memory }),
    cache,
    identityEmails: void 0,
    users: new TestUserApi({}),
    sessionBound: signInSecurityFixture({ now }).sessionBound,
    now,
  });
  const pipeline = buildAuthLifecyclePipeline({ sessions });
  const lanes = new Map<string, EventSubscriberDefinition>();
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  const lane = (name: string): EventSubscriberDefinition => {
    const definition = lanes.get(`${AUTH_LIFECYCLE_PIPELINE_NAME}.${name}`);
    if (!definition) throw new Error(`no ${name} lane mounted`);
    return definition;
  };

  return { lane, memory, cache };
}

const REMOVED: OrganizationMemberRemovedEventData = {
  tenantId: "organization-1",
  organizationId: "organization-1",
  userId: "sam",
  occurredAt: 1_500,
  removedByUserId: null,
};

const removedEvent: Event = {
  id: "event-removed",
  aggregateId: REMOVED.organizationId,
  aggregateType: "organization",
  tenantId: createTenantId(REMOVED.tenantId),
  createdAt: REMOVED.occurredAt,
  occurredAt: REMOVED.occurredAt,
  type: ORGANIZATION_MEMBER_REMOVED_EVENT_TYPE,
  version: ORGANIZATION_MEMBER_REMOVED_EVENT_VERSION,
  data: REMOVED,
};

const ERASED: UserErasedEventData = {
  tenantId: "sam",
  userId: "sam",
  occurredAt: 2_500,
  organizationIds: ["organization-1"],
};

const erasedEvent: Event = {
  id: "event-erased",
  aggregateId: "sam",
  aggregateType: "user",
  tenantId: createTenantId(ERASED.tenantId),
  createdAt: ERASED.occurredAt,
  occurredAt: ERASED.occurredAt,
  type: USER_ERASED_EVENT_TYPE,
  version: USER_LIFECYCLE_EVENT_VERSION,
  data: ERASED,
};

describe("auth's session lanes for a person who left", () => {
  describe("when organization records a member as removed", () => {
    /** @scenario A removed member's sessions end, as a disabled member's do */
    it("ends their stored sessions and clears every cached copy", async () => {
      const { lane, memory, cache } = world({ storedSession: true });

      await lane("revokeRemovedMemberSessions").handle(removedEvent, {
        tenantId: REMOVED.tenantId,
        aggregateId: REMOVED.organizationId,
      });

      expect(memory.db.Session).toEqual([]);
      expect([...cache.values.keys()]).toEqual([]);
    });
  });

  describe("when user records a person as erased after their rows are gone", () => {
    /** @scenario An erased person's cached session copies are cleared */
    it("clears every cached copy from the person's session index", async () => {
      const { lane, cache } = world({ storedSession: false });

      await lane("clearErasedPersonSessions").handle(erasedEvent, {
        tenantId: ERASED.tenantId,
        aggregateId: ERASED.userId,
      });

      expect([...cache.values.keys()]).toEqual([]);
    });
  });
});
