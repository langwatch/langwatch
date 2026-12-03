/**
 * @vitest-environment node
 * The hourly sweep from its scheduled intent down: the module's own app over memory repositories
 * and the real authz module, asserting on key rows and on the grants and roles authz still holds.
 */
import {
  AGENT_SANDBOX_API_KEY_NAME,
  LANGY_SESSION_API_KEY_NAME,
  WORKFLOW_RUN_API_KEY_NAME,
} from "@langwatch/api-key-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NOTHING_HELD,
  type SystemKeysOverMemory,
  systemKeysOverMemory,
} from "../../services/__tests__/system-keys.fixture.ts";
import { AGENT_SANDBOX_KEY_REAP_PROCESS_NAME } from "../agent-sandbox-key-reap.process.ts";
import { apiKeyEventing } from "../api-key.pipeline.ts";

const SWEPT_NAMES = [
  LANGY_SESSION_API_KEY_NAME,
  AGENT_SANDBOX_API_KEY_NAME,
  WORKFLOW_RUN_API_KEY_NAME,
];

describe("given the hourly system key sweep over the real app and authz", () => {
  let world: SystemKeysOverMemory;

  beforeEach(async () => {
    world = await systemKeysOverMemory();
  });
  afterEach(() => world.stop());

  /** One scheduled tick, as the outbox runs it. */
  const tick = async () => {
    const definition = apiKeyEventing.build({
      participation: "consume",
      repositories: world.repositories,
      app: world.app,
      processStore: InMemoryProcessStore.createForTesting(),
    });
    const process = definition.processManagers.get(AGENT_SANDBOX_KEY_REAP_PROCESS_NAME);
    await process!.config.intents!.reap!.run({ scheduledFor: 0 } as never, {} as never);
  };

  describe("when a key of each swept name has elapsed and others have not", () => {
    /** @scenario The hourly sweep releases the grants of the Langy session keys it retires */
    /** @scenario The worker composes the sandbox sweep from the feature package */
    it("revokes the elapsed keys and releases their grants and custom roles only", async () => {
      const elapsed = [];
      for (const name of SWEPT_NAMES) {
        elapsed.push(await world.key({ name, expiresAt: world.anHourAgo() }));
      }
      const kept = [
        await world.key({ expiresAt: world.inAnHour() }),
        await world.key({
          name: WORKFLOW_RUN_API_KEY_NAME,
          expiresAt: world.anHourAgo(),
          systemManaged: false,
        }),
      ];

      await tick();

      for (const key of elapsed) {
        expect(await world.revokedAt(key)).not.toBeNull();
        expect(await world.heldBy(key)).toEqual(NOTHING_HELD);
      }
      for (const key of kept) {
        expect(await world.revokedAt(key)).toBeNull();
        expect(await world.heldBy(key)).toEqual(world.allOf(key));
      }
    });

    /** @scenario The hourly sweep releases the grants of the Langy session keys it retires */
    it("replaces the elapsed key's shared answer with a refusal", async () => {
      const set = vi.spyOn(world.repositories.answers, "set");
      await world.key({ expiresAt: world.anHourAgo() });

      await tick();

      const [written] = set.mock.calls.map(([input]) => input);
      expect(await world.repositories.answers.findValues({ key: written!.key })).toEqual([
        "revoked",
      ]);
    });
  });

  describe("when authz fails for one organization while the tick releases", () => {
    /** @scenario A release the hourly sweep could not finish is tried again */
    it("fails the tick, releases the other organization's key, and the next tick the rest", async () => {
      const acme = await world.key({ expiresAt: world.anHourAgo() });
      const other = await world.key({ organizationId: "org_other", expiresAt: world.anHourAgo() });
      world.failNext({
        operation: "listApiKeyBindings",
        organizationId: acme.organizationId,
      });

      await expect(tick()).rejects.toThrow(/could not be released/);

      expect(await world.revokedAt(acme)).not.toBeNull();
      expect(await world.heldBy(acme)).toEqual(world.allOf(acme));
      expect(await world.heldBy(other)).toEqual(NOTHING_HELD);

      await tick();

      expect(await world.heldBy(acme)).toEqual(NOTHING_HELD);
    });
  });

  describe("when an earlier run stopped between its revoke and its release", () => {
    /** @scenario A release the hourly sweep could not finish is tried again */
    it("releases the revoked key's grants, though no key is left to revoke", async () => {
      const interrupted = await world.key({ revoked: true });

      await tick();

      expect(await world.heldBy(interrupted)).toEqual(NOTHING_HELD);
    });

    /** @scenario A release the hourly sweep could not finish is tried again */
    it("releases them when the worker only comes back six days later", async () => {
      const interrupted = await world.key({ revoked: true });
      const unfinished = await world.key({ pending: true });

      await world.app.releaseRecentlyRevokedGrants({ now: nowInstant().add({ hours: 6 * 24 }) });

      expect(await world.heldBy(interrupted)).toEqual(NOTHING_HELD);
      expect(await world.heldBy(unfinished)).toEqual(NOTHING_HELD);
    });
  });

  describe("when a mint wrote its key and grants but never activated it", () => {
    /** @scenario A release the hourly sweep could not finish is tried again */
    it("keeps the grants while activation is still possible and releases them after", async () => {
      const unfinished = await world.key({ pending: true });

      await tick();
      expect(await world.heldBy(unfinished)).toEqual(world.allOf(unfinished));

      await world.app.releaseRecentlyRevokedGrants({ now: nowInstant().add({ hours: 25 }) });
      expect(await world.heldBy(unfinished)).toEqual(NOTHING_HELD);
    });
  });
});
