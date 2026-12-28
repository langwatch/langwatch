// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The real module placing a capped online evaluation's project through its own project copy.
 * @see enterprise/modules/nurturing/specs/online-evaluation-capped.feature
 */
import { EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE } from "@langwatch/evaluation-contract";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryPostHogChannel } from "../../channels/memory/memory.posthog.channel.ts";
import { MemoryNurturingProjectDirectoryRepository } from "../../repositories/memory/memory.nurturing-project-directory.repository.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { NurturingModule } from "../nurturing.app.ts";

/** The module over memory stores placing project-1 in org-1, whose members are jane and joe. */
async function nurturingPlacingProjectOne() {
  const posthog = MemoryPostHogChannel.create();
  const app = await NurturingModule.create({
    dependencies: {
      users: createApiFixture<UserApi>({}, "UserApi"),
      organizations: createApiFixture<OrganizationApi>(
        {
          getAllMembers: async ({ organizationId }) =>
            (organizationId === "org-1" ? [{ id: "user-jane" }, { id: "user-joe" }] : []) as never,
        },
        "OrganizationApi",
      ),
    },
    config: {
      customerIoRegion: void 0,
      customerIoBaseUrl: void 0,
      posthogKey: void 0,
      posthogHost: void 0,
      emailVerifiedSync: {
        enabled: false,
        scope: "list",
        userIds: [],
        maxPerRun: 500,
        laterRunsBeforeAlarm: 4,
      },
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    repositories: {
      ...MemoryNurturingRepositories.create(),
      projects: MemoryNurturingProjectDirectoryRepository.create({
        placed: new Map([["project-1", "org-1"]]),
      }),
    },
    channels: { customerIo: void 0, posthog },
  });
  const pipeline = app.pipeline();
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({ registerEventSubscriber: (subscriber) => void subscribers.push(subscriber) });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  /** Hands one event to every nurturing peer subscriber on its type, as the worker would. */
  const deliverFact = async (event: Event) => {
    for (const subscriber of subscribers.filter(({ eventTypes }) =>
      eventTypes.includes(event.type),
    )) {
      await subscriber.handle(event, { tenantId: event.tenantId, aggregateId: event.aggregateId });
    }
    for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { posthog, deliverFact };
}

/** Evaluation's capped fact for monitor-1 of the project, as the daily cap records it. */
function cappedFact(projectId: string): Event {
  return {
    id: `evt-capped-${projectId}`,
    aggregateId: "monitor-1",
    aggregateType: "online_evaluation",
    tenantId: createTenantId(projectId),
    createdAt: 1_000,
    occurredAt: 1_000,
    type: EVALUATION_ONLINE_EVALUATION_CAPPED_EVENT_TYPE,
    version: "2026-12-13",
    data: {
      tenantId: projectId,
      occurredAt: 1_000,
      projectId,
      monitorId: "monitor-1",
      day: "2026-12-13",
      capUsd: 5,
      monitorRevision: 900,
      spentUsd: 5.02,
      resumesAt: Date.UTC(2026, 11, 14),
    },
  } as Event;
}

describe("given the nurturing module over its own project copy", () => {
  describe("when an online evaluation of a placed project reaches its cap", () => {
    /** @scenario "Nurturing tells Customer.io and PostHog when an online evaluation reaches its daily cap" */
    it("tracks online_evaluation_capped for every member of the project's organization", async () => {
      const { posthog, deliverFact } = await nurturingPlacingProjectOne();

      await deliverFact(cappedFact("project-1"));

      expect(posthog.tracked.map(({ userId, event }) => ({ userId, event }))).toEqual([
        { userId: "user-jane", event: "online_evaluation_capped" },
        { userId: "user-joe", event: "online_evaluation_capped" },
      ]);
    });
  });

  describe("when the project is not in nurturing's copy", () => {
    /** @scenario "Nurturing tells Customer.io and PostHog when an online evaluation reaches its daily cap" */
    it("tells no one", async () => {
      const { posthog, deliverFact } = await nurturingPlacingProjectOne();

      await deliverFact(cappedFact("project-unplaced"));

      expect(posthog.tracked).toEqual([]);
    });
  });
});
