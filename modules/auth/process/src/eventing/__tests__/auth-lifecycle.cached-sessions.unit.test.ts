/**
 * @vitest-environment node
 * A disabled membership's session revocation fails while a cached copy stays, so the lane runs
 * it again (ADR-210). Spec: modules/auth/specs/retired-person-session.feature
 */
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import {
  ORGANIZATION_MEMBER_DISABLED_EVENT_TYPE,
  ORGANIZATION_MEMBER_DISABLED_EVENT_VERSION,
  type OrganizationMemberDisabledEventData,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, toDate, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { TestUserApi } from "../../app/__tests__/support/test-user-api.ts";
import type { AuthSessionCacheRepository } from "../../repositories/auth-session-cache.repository.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { signInSecurityFixture } from "../../services/__tests__/sign-in-security.fixture.ts";
import { BrowserSessionService } from "../../services/browser-session.service.ts";
import { AUTH_LIFECYCLE_PIPELINE_NAME } from "../auth-lifecycle.events.ts";
import { buildAuthLifecyclePipeline } from "../auth-lifecycle.pipeline.ts";

const NOW = Temporal.Instant.from("2026-12-02T09:00:00.000Z");
const LANE = `${AUTH_LIFECYCLE_PIPELINE_NAME}.revokeDisabledMemberSessions`;
const DISABLED: OrganizationMemberDisabledEventData = {
  tenantId: "organization-1",
  organizationId: "organization-1",
  userId: "sam",
  occurredAt: 1_500,
  disabledByUserId: "user-admin",
};

const disabledEvent: Event = {
  id: "event-1",
  aggregateId: DISABLED.organizationId,
  aggregateType: "organization",
  tenantId: createTenantId(DISABLED.tenantId),
  createdAt: DISABLED.occurredAt,
  occurredAt: DISABLED.occurredAt,
  type: ORGANIZATION_MEMBER_DISABLED_EVENT_TYPE,
  version: ORGANIZATION_MEMBER_DISABLED_EVENT_VERSION,
  data: DISABLED,
};

/** A cache holding one copy of the person's session that refuses every delete. */
class UnavailableCache implements AuthSessionCacheRepository {
  async findValues(): Promise<string[]> {
    return [JSON.stringify([{ token: "token-sam", expiresAt: Date.parse("2030-01-01") }])];
  }

  async set(): Promise<void> {}

  async delete(): Promise<void> {
    throw new Error("session cache unavailable");
  }
}

function lane(): { definition: EventSubscriberDefinition; memory: MemoryAuthDatabase } {
  const now = (): Instant => NOW;
  const memory = MemoryAuthDatabase.create();
  memory.db.Session.push({
    id: "session-sam",
    userId: "sam",
    sessionToken: "token-sam",
    createdAt: toDate(NOW),
    updatedAt: toDate(NOW),
    lastSeenAt: toDate(NOW),
    expires: new Date("2030-01-01T00:00:00.000Z"),
  });
  const sessions = BrowserSessionService.create({
    docsKeys: { revokeDocsSessionKeys: async () => ({ revoked: true as const }) },
    sessions: MemoryAuthSessionRepository.create({ memory }),
    cache: new UnavailableCache(),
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
  const definition = lanes.get(LANE);
  if (!definition) throw new Error("no member-disabled session lane mounted");

  return { definition, memory };
}

describe("auth's member-disabled session lane over the shared session cache", () => {
  describe("when the cache refuses to delete the person's cached session", () => {
    /** @scenario A disabled membership's session revocation runs again until the copies are gone */
    it("ends the stored session and fails the delivery, so the lane runs it again", async () => {
      const { definition, memory } = lane();

      await expect(
        definition.handle(disabledEvent, {
          tenantId: DISABLED.tenantId,
          aggregateId: DISABLED.organizationId,
        }),
      ).rejects.toThrow("session cache unavailable");
      expect(memory.db.Session).toEqual([]);
    });
  });
});
