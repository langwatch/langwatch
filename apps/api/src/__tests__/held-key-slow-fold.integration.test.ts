/**
 * @vitest-environment node
 * The real `ApiKeyApi.createHeld` over the real authz ledger and grants pipeline, in one worker
 * whose shared queue the test holds so each fold lands between tries (api-key.feature).
 */
import { randomBytes } from "node:crypto";

import { ApiKeyApi, type CreateHeldApiKeyInput } from "@langwatch/api-key-contract";
import {
  AuthzApi,
  GRANT_ATTACHED_EVENT_TYPE,
  ROLE_DEFINED_EVENT_TYPE,
} from "@langwatch/authz-contract";
import { parseProcessConfig } from "@langwatch/config";
import { createTenantId, EventSourcing } from "@langwatch/eventing";
import {
  EventStoreMemory,
  type EventSourcedQueueDefinition,
  type EventSourcedQueueProcessor,
} from "@langwatch/eventing/testing";
import { ModuleApiToken, type TokenIdentity } from "@langwatch/module";
import { bootInstalledProcess, processConfig } from "@langwatch/process";
import {
  memoryStores,
  type MemoryStores,
  type StoresMemberSource,
} from "@langwatch/process-stores";
import { testPeer, type TestPeer } from "@langwatch/process/testing";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";

/** Synthetic deployment settings made fresh per run: nothing here is read from `.env`. */
const ENVIRONMENT = {
  NODE_ENV: "test",
  BASE_HOST: "http://langwatch.test",
  API_KEY_PEPPER: randomBytes(32).toString("hex"),
} as const;
const resolver = SecretsResolver.over(SecretsChain.start({ environment: ENVIRONMENT }).withEnv());

const BOOTED = new Set(["authz", "api-key"]);
const installed = processModules.filter((module) => BOOTED.has(module.name));

const ORG = "org_held";
/** authz's grants aggregate, private to it (authz-process eventing/authz-grant.events.ts). */
const AUTHZ_GRANT_AGGREGATE_TYPE = "authz_grant";
/** `HELD_KEY_GRANT_RETRY_AFTER_MS`, private to api-key: held-key-mint.service.ts. */
const HELD_KEY_RETRY_AFTER_MS = 40_000;
const REFUSED = {
  code: "authz_grant_not_confirmed",
  retryable: true,
  retryAfterMs: HELD_KEY_RETRY_AFTER_MS,
};
/** The held-key mint's own key: system-managed, so it asks no organization or project peer. */
const KEY: CreateHeldApiKeyInput["key"] = {
  name: "Held key",
  organizationId: ORG,
  userId: null,
  createdByUserId: null,
  isSystemManaged: true,
  permissionMode: "restricted",
  permissions: ["traces:view"],
  bindings: [{ role: "CUSTOM", scopeType: "ORGANIZATION", scopeId: ORG }],
  expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
};

type QueuePayload = Record<string, unknown>;

/**
 * The worker's shared queue (Redis in production) with a hand on the tap: a held job waits as one
 * on an undrained queue does; drained, each runs at once through the runtime's own job runner.
 */
function heldQueue() {
  let runJob: EventSourcedQueueDefinition<QueuePayload>["process"] | undefined;
  let holding = false;
  const held: QueuePayload[] = [];
  const run = (payload: QueuePayload) => {
    if (!runJob) throw new Error("The runtime built no shared queue");
    return runJob(payload);
  };
  const queue: EventSourcedQueueProcessor<QueuePayload> = {
    send: async (payload) => {
      if (holding) held.push(payload);
      else await run(payload);
    },
    sendBatch: async (payloads) => {
      for (const payload of payloads) await queue.send(payload);
    },
    close: async () => undefined,
    waitUntilReady: async () => undefined,
  };

  return {
    factory: (definition: EventSourcedQueueDefinition<QueuePayload>) => {
      runJob = definition.process;
      return queue;
    },
    hold: () => {
      holding = true;
    },
    heldCount: () => held.length,
    drain: async () => {
      holding = false;
      for (const payload of held.splice(0)) await run(payload);
    },
  };
}

/** Every peer the booted modules demand or bind and the suite does not boot, as a fixture. */
function peerDoubles(): TestPeer[] {
  const demanded = new Set(
    installed.flatMap((module) => [
      ...Object.values(module.dependencies),
      ...Object.values(module.transportDependencies),
      ...Object.values(module.channelRegistry?.definitions.live.binds ?? {}),
    ]),
  );

  return [...demanded].flatMap((token: TokenIdentity) => {
    if (!(token instanceof ModuleApiToken) || BOOTED.has(token.name)) return [];
    const fixture = createApiFixture<object>({}, `${token.name} peer`);

    return [testPeer<object>({ token, instance: fixture })];
  });
}

/** The memory stores, plus the eventing runtime the process reads by name. */
function storesWithEventing({
  stores,
  eventing,
}: {
  stores: MemoryStores;
  eventing: EventSourcing;
}): StoresMemberSource {
  return {
    tier: stores.tier,
    order: [...stores.order, "eventing"],
    read: (name) => (name === "eventing" ? eventing : stores.read(name)),
  };
}

// Each boot builds its own memory repositories, so a second boot would share no rows: one worker
// both serves the calls and, once its queue drains, folds them (ARCHITECTURE §9).
async function bootWorker({ stores, eventing }: { stores: MemoryStores; eventing: EventSourcing }) {
  return bootInstalledProcess({
    role: "worker",
    modules: installed,
    config: parseProcessConfig({
      owners: processConfig(installed, "worker"),
      environment: ENVIRONMENT,
    }),
    stores: storesWithEventing({ stores, eventing }),
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
    peers: peerDoubles(),
  });
}

/** Polls a real read until the fold it waits on shows; never a fixed sleep. */
async function untilLanded<Value>({
  read,
  landed,
}: {
  read: () => Promise<Value>;
  landed: (value: Value) => boolean;
}): Promise<Value> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const value = await read();
    if (landed(value)) return value;
    if (Date.now() > deadline) throw new Error("The fold never landed");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("given the api-key and authz modules installed in one worker over memory stores", () => {
  describe("when the key's role folds only after the first try and its grant after the second", () => {
    /** @scenario "A held key whose role and grant land between its tries is one key with one of each" */
    it("refuses two tries at the held key's pace and activates the first try's key on the third", async () => {
      const stores = memoryStores();
      const queue = heldQueue();
      const eventStore = EventStoreMemory.createForTesting();
      // No process manager is on this path; declining them keeps the hourly reaps out of the run.
      const eventing = new EventSourcing({
        eventStore,
        queueFactory: queue.factory,
        processManagerMode: "producer-only",
        processStore: stores.processStore,
      });
      const runtime = await bootWorker({ stores, eventing });
      const eventsOf = async ({ aggregateId, type }: { aggregateId: string; type: string }) =>
        (
          await eventStore.getEvents({
            aggregateId,
            context: { tenantId: createTenantId(ORG) },
            aggregateType: AUTHZ_GRANT_AGGREGATE_TYPE,
          })
        ).filter((event) => event.type === type);

      try {
        const apiKeys = runtime.service(ApiKeyApi);
        const authz = runtime.service(AuthzApi);
        const ask = () => apiKeys.createHeld({ holdKey: "held-1", key: KEY });
        const keyFacts = () => apiKeys.findKeyFactsForOrganization({ organizationId: ORG });

        // Each refused try waits out the ledger's fixed 10 s read-your-writes hold.
        queue.hold();
        await expect(ask()).rejects.toMatchObject(REFUSED);
        expect(queue.heldCount()).toBeGreaterThan(0);
        const [pending, ...others] = await keyFacts();
        if (!pending) throw new Error("The first try wrote no key");
        expect(others).toEqual([]);
        expect(pending.revokedAt).not.toBeNull();
        const roleId = `apikey:${pending.id}`;

        await queue.drain();
        await untilLanded({
          read: () => authz.findRolePermissions({ organizationId: ORG, roleIds: [roleId] }),
          landed: (roles) => roles.length === 1,
        });
        queue.hold();
        await expect(ask()).rejects.toMatchObject(REFUSED);

        await queue.drain();
        const [grant] = await untilLanded({
          read: () => authz.listApiKeyBindings({ organizationId: ORG, apiKeyIds: [pending.id] }),
          landed: (bindings) => bindings.length === 1,
        });
        if (!grant) throw new Error("The key's grant never folded");
        const third = await ask();
        const fourth = await ask();

        expect(third).toEqual({ token: expect.any(String), apiKeyId: pending.id, created: true });
        expect(fourth).toEqual({ ...third, created: false });
        expect(await keyFacts()).toEqual([
          expect.objectContaining({
            id: pending.id,
            revokedAt: null,
            permissions: ["traces:view"],
          }),
        ]);
        expect(await eventsOf({ aggregateId: roleId, type: ROLE_DEFINED_EVENT_TYPE })).toHaveLength(
          1,
        );
        expect(
          await eventsOf({ aggregateId: grant.id, type: GRANT_ATTACHED_EVENT_TYPE }),
        ).toHaveLength(1);
      } finally {
        await runtime.stop();
        await eventing.close();
      }
    }, 60_000);
  });
});
