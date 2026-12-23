/**
 * AuthzApi.recordUserDeactivated: a deactivation handed to authz directly changes the standing
 * credentials are held to at once, and the fact folded later repeats it (ADR-210).
 * Spec: modules/authz/specs/credential-standing.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzUserStandingRepository } from "../../repositories/memory/memory.authz-user-standing.repository.ts";
import { MemoryAuthzRepositories } from "../../repositories/memory/memory.authz.repositories.ts";
import { AuthzModule, type AuthzSetup } from "../authz.app.ts";
import { memoryAuthzChannels } from "./authz-channels.fixture.ts";

const ORGANIZATION = "org_standing";
const ALICE = "user_alice";
const DEACTIVATED_AT = 1_700_000_000_000;

function composeOver(memory: AuthzMemoryStore) {
  memory.memberships.set(memory.membershipKey(ORGANIZATION, ALICE), {
    role: "ADMIN",
    disabled: false,
    membershipStamp: `stamp_${ALICE}`,
    pendingSsoGrantId: null,
    createdAt: Temporal.Instant.fromEpochMilliseconds(0),
  });
  const app = AuthzModule.create({
    dependencies: {},
    config: {
      epochCacheEnabled: false,
      demoProjectId: undefined,
      demoProjectUserId: undefined,
      demoProjectSlug: undefined,
      personalProjectsSealedOrganizationIds: [],
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: createApiFixture<AuthzSetup["secrets"]>(),
    channels: memoryAuthzChannels(),
    repositories: {
      ...MemoryAuthzRepositories.create(),
      userStandings: MemoryAuthzUserStandingRepository.create({ memory }),
    },
  });
  return app;
}

describe("AuthzApi.recordUserDeactivated", () => {
  describe("when a deactivation is handed to authz with its stored stamp", () => {
    /** @scenario A deactivation handed to authz directly changes standing at once */
    it("holds the person out of standing before any fact is folded", async () => {
      const app = composeOver(AuthzMemoryStore.create());

      await app.recordUserDeactivated({ userId: ALICE, occurredAt: DEACTIVATED_AT });

      await expect(
        app.getStanding({ organizationId: ORGANIZATION, userId: ALICE }),
      ).resolves.toEqual({ person: false, organization: false });
    });

    /** @scenario A deactivation handed to authz directly changes standing at once */
    it("lets a later reactivation apply, and the same fact folded again change nothing", async () => {
      const memory = AuthzMemoryStore.create();
      const app = composeOver(memory);
      const standings = MemoryAuthzUserStandingRepository.create({ memory });

      await app.recordUserDeactivated({ userId: ALICE, occurredAt: DEACTIVATED_AT });
      await standings.recordReactivated({
        userId: ALICE,
        at: Temporal.Instant.fromEpochMilliseconds(DEACTIVATED_AT + 1),
      });
      await standings.recordDeactivated({
        userId: ALICE,
        at: Temporal.Instant.fromEpochMilliseconds(DEACTIVATED_AT),
      });

      await expect(
        app.getStanding({ organizationId: ORGANIZATION, userId: ALICE }),
      ).resolves.toEqual({ person: true, organization: true });
    });
  });

  describe("when the input names no person", () => {
    it("refuses it", async () => {
      const app = composeOver(AuthzMemoryStore.create());

      await expect(
        app.recordUserDeactivated({ userId: "", occurredAt: DEACTIVATED_AT }),
      ).rejects.toThrow(ZodError);
    });
  });
});
