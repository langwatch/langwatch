/**
 * @vitest-environment node
 * The key map push's triggers: three peer subscribers that throw for the outbox's retry, and the
 * 5-minute pass that warns and visits each pushed organisation alone.
 * Spec: specs/lwql/isolation.feature
 */
import type { EventSubscriberDefinition, JsonValue } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import {
  PROJECT_ARCHIVED_EVENT_TYPE,
  PROJECT_CREATED_EVENT_TYPE,
  PROJECT_REVIVED_EVENT_TYPE,
} from "@langwatch/project-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryLwqlUnconfirmedSinceRepository } from "../../repositories/memory/memory.langwatch-ql-unconfirmed-since.repository.ts";
import {
  LWQL_KEY_MAP_PUSH_INTERVAL_MS,
  LWQL_KEY_MAP_PUSH_PROCESS_NAME,
  lwqlKeyMapPushWake,
} from "../analytics-lwql-key-map-push.process.ts";
import { buildLwqlReconvergence } from "../analytics-lwql-reconvergence.pipeline.ts";

type PushInput = { organizationId: string; onFailure: "throw" | "warn" };

/** The pipeline over an app that records its pushes; `failFor` makes that organisation fail. */
function pipelineOver({
  pushed = [],
  failFor,
  failure = "reject",
}: {
  pushed?: readonly string[];
  failFor?: string;
  failure?: "reject" | "outcome";
} = {}) {
  const pushes: PushInput[] = [];
  const definition = buildLwqlReconvergence({
    unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
    app: {
      probeLwqlAccessModelOwner: async () => "config_store",
      refreshLwqlAccessModelAnswer: async () => undefined,
      keepLwqlReaderProfile: () => Promise.resolve(),
      convergeLwqlAccessModel: async () => undefined,
      findLwqlAppOwnedDrift: async () => ({ clickHouse: [], postgres: [], isKeyMapMissing: false }),
      convergeLwqlAppOwnedObjects: async () => undefined,
      syncLwqlKeyMapRow: async () => undefined,
      fillLwqlProjectKeys: async () => ({}),
      pushLwqlKeyMap: async (input: PushInput) => {
        pushes.push(input);
        if (input.organizationId !== failFor) return { kind: "pushed" };
        if (failure === "reject") throw new Error("login refused");
        return { kind: "failed" };
      },
      findPushedLwqlOrganizationIds: () => pushed,
    },
  });
  const subscribers = new Map<string, EventSubscriberDefinition>();
  const registry = {
    registerEventSubscriber: (subscriber: EventSubscriberDefinition) =>
      void subscribers.set(subscriber.name, subscriber),
  };
  for (const projection of definition.globalProjections ?? []) {
    projection.register(registry as never);
  }
  const subscriber = (name: string) => {
    const found = [...subscribers.values()].find((each) => each.name.endsWith(name));
    if (found === undefined) throw new Error(`no peer subscriber named ${name}`);
    return found;
  };
  return { definition, pushes, subscriber };
}

function eventOf({ type, organizationId }: { type: string; organizationId: string }) {
  return {
    id: `event-${type}`,
    aggregateId: "project-1",
    aggregateType: "project",
    tenantId: "project-1",
    createdAt: 1,
    occurredAt: 1,
    type,
    version: "2026-10-09",
    data: { tenantId: "project-1", projectId: "project-1", organizationId, occurredAt: 1 },
  } as never;
}

const CONTEXT = { tenantId: "project-1", aggregateId: "project-1" } as never;

describe("the key map push's peer subscribers", () => {
  describe.each([
    { lane: "pushLwqlKeyMapOnProjectCreated", type: PROJECT_CREATED_EVENT_TYPE },
    { lane: "pushLwqlKeyMapOnProjectArchived", type: PROJECT_ARCHIVED_EVENT_TYPE },
    { lane: "pushLwqlKeyMapOnProjectRevived", type: PROJECT_REVIVED_EVENT_TYPE },
  ])("given the $lane lane", ({ lane, type }) => {
    /** @scenario "An event-driven reconcile that fails throws for retry; a periodic one warns" */
    it("when its event is delivered, then it pushes that organisation with onFailure throw", async () => {
      const { pushes, subscriber } = pipelineOver();

      await subscriber(lane).handle(eventOf({ type, organizationId: "org-a" }), CONTEXT);

      expect(subscriber(lane).eventTypes).toEqual([type]);
      expect(pushes).toEqual([{ organizationId: "org-a", onFailure: "throw" }]);
    });

    /** @scenario "An event-driven reconcile that fails throws for retry; a periodic one warns" */
    it("when the push fails, then the delivery throws so the outbox retries", async () => {
      const { subscriber } = pipelineOver({ failFor: "org-a" });

      await expect(
        subscriber(lane).handle(eventOf({ type, organizationId: "org-a" }), CONTEXT),
      ).rejects.toThrow("login refused");
    });
  });
});

describe("the key map push's 5-minute pass", () => {
  const wake = (organizationIds: readonly string[], at: number) => {
    const push = vi.fn((messageKey: string, payload: JsonValue) => ({
      messageKey,
      intentType: "push",
      payload,
    }));
    const evolution = lwqlKeyMapPushWake({ organizationIds: () => organizationIds })(
      { lastWakeAt: null },
      {
        at,
        now: at,
        key: LWQL_KEY_MAP_PUSH_PROCESS_NAME,
        projectId: "__global__",
        intent: intentAccessorOf({ push }),
      },
    );
    return { evolution, push };
  };

  describe("when it wakes over the pushed organisations", () => {
    /** @scenario "The reconvergence schedule pushes only the organisations in pushed mode" */
    it("then it asks for one intent per organisation, keyed by organisation and slot", () => {
      const { push } = wake(["org-a", "org-b"], 1_000);

      expect(push.mock.calls.map(([key]) => key)).toEqual(["push:org-a:1000", "push:org-b:1000"]);
    });

    it("then two workers waking the same slot ask for the same keys", () => {
      const keys = (at: number) => wake(["org-a"], at).push.mock.calls.map(([key]) => key);

      expect(keys(5_000)).toEqual(keys(5_000));
      expect(keys(5_000 + LWQL_KEY_MAP_PUSH_INTERVAL_MS)).not.toEqual(keys(5_000));
    });

    it("then it asks for nothing when no organisation is pushed", () => {
      expect(wake([], 1_000).push).not.toHaveBeenCalled();
    });
  });

  describe("when the organisations' intents run and one of them fails", () => {
    /** @scenario "An event-driven reconcile that fails throws for retry; a periodic one warns" */
    it("then each is pushed with onFailure warn and the next organisation is still pushed", async () => {
      const { definition, pushes } = pipelineOver({
        pushed: ["org-a", "org-b"],
        failFor: "org-a",
        failure: "outcome",
      });
      const run = definition.processManagers.get(LWQL_KEY_MAP_PUSH_PROCESS_NAME)?.config.intents
        ?.push?.run;
      if (!run) throw new Error("the pipeline declares no push intent");
      const delivery = {
        processName: LWQL_KEY_MAP_PUSH_PROCESS_NAME,
        projectId: "__global__",
        processKey: LWQL_KEY_MAP_PUSH_PROCESS_NAME,
        tenantId: "__global__",
        messageKey: "push",
        attempt: 1,
      };

      for (const organizationId of ["org-a", "org-b"]) {
        await run({ organizationId, scheduledFor: 1 }, delivery);
      }

      expect(pushes).toEqual([
        { organizationId: "org-a", onFailure: "warn" },
        { organizationId: "org-b", onFailure: "warn" },
      ]);
    });
  });
});
