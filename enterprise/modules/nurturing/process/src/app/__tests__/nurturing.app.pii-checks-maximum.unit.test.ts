// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The real module asking organization who its admins are, to tell them about their PII checks.
 * @see enterprise/modules/nurturing/specs/pii-checks-maximum.feature
 */
import { PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryPostHogChannel } from "../../channels/memory/memory.posthog.channel.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { NurturingModule } from "../nurturing.app.ts";

/** The module over memory stores; org-1 has the admins jane and joe, and the member ann. */
async function nurturingOverAdmins() {
  const posthog = MemoryPostHogChannel.create();
  const app = await NurturingModule.create({
    dependencies: {
      users: createApiFixture<UserApi>({}, "UserApi"),
      organizations: createApiFixture<OrganizationApi>(
        {
          findAdministrators: async ({ organizationId }) =>
            organizationId === "org-1"
              ? ["user-jane", "user-joe"].map((userId) => ({ userId, name: null, email: null }))
              : [],
          getAllMembers: async () =>
            [{ id: "user-jane" }, { id: "user-joe" }, { id: "user-ann" }] as never,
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

describe("given the nurturing module over an organization with two admins and a member", () => {
  /** @scenario "Nurturing tells the organization's admins about their PII checks maximum" */
  it("tracks the notice for each admin and not for the member", async () => {
    const { posthog, deliverFact } = await nurturingOverAdmins();

    await deliverFact({
      id: "evt-noticed",
      aggregateId: "org-1",
      aggregateType: "pii_redaction_spend",
      tenantId: createTenantId("org-1"),
      createdAt: 1_000,
      occurredAt: 1_000,
      type: PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE,
      version: "2026-12-26",
      data: {
        tenantId: "org-1",
        occurredAt: 1_000,
        organizationId: "org-1",
        alert: "maximum",
        month: "2026-12",
        usedNanoUsd: 100_000_000_000,
        maximumNanoUsd: 100_000_000_000,
        charged: false,
        guardrails: false,
        resumesAt: Date.UTC(2027, 0, 1),
      },
    } as Event);

    expect(posthog.tracked.map(({ userId, event }) => ({ userId, event }))).toEqual([
      { userId: "user-jane", event: "pii_checks_maximum_noticed" },
      { userId: "user-joe", event: "pii_checks_maximum_noticed" },
    ]);
  });
});
