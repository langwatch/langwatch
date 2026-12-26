// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The usage sync as the module composes it. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryNurturingOrganizationCreatedRepository } from "../../repositories/memory/memory.nurturing-organization-created.repository.ts";
import { MemoryNurturingProjectPlacementRepository } from "../../repositories/memory/memory.nurturing-project-placement.repository.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { utcDayOf } from "../../rules/nurturing-time.rules.ts";
import { traceDayKeyOf } from "../../rules/nurturing-trace-day.rules.ts";
import { peopleWithEmails } from "../../services/__tests__/nurturing-person-email.test-helpers.ts";
import { NurturingHoldUnreadError } from "../../services/nurturing.service.ts";
import { NurturingModule } from "../nurturing.app.ts";

/** An organization inside its counting window that traced today, with one other member. */
async function tracedOrganization({
  findHeldSignUps,
}: {
  findHeldSignUps: OrganizationApi["findHeldSignUps"];
}) {
  const now = Date.now();
  const day = utcDayOf(now);
  const bodies: string[] = [];
  const channel = HttpCustomerIoChannel.create({
    config: { customerIoApiKey: "key", customerIoRegion: "us" },
    fetchFn: vi.fn<typeof fetch>(async (_url, init) => {
      if (typeof init?.body === "string") bodies.push(init.body);
      return new Response(null, { status: 200 });
    }),
  });
  const repositories = {
    ...MemoryNurturingRepositories.create(),
    placements: MemoryNurturingProjectPlacementRepository.create({
      placed: new Map([["project-1", "org-1"]]),
    }),
    organizationsCreated: MemoryNurturingOrganizationCreatedRepository.create({
      createdAt: new Map([["org-1", now - 24 * 60 * 60 * 1000]]),
    }),
  };
  await repositories.milestones.recordOrganization({
    organizationId: "org-1",
    adminUserId: "admin-1",
    seeded: false,
  });
  await repositories.members.recordMembershipChange({
    organizationId: "org-1",
    userId: "member-2",
    change: "joined",
    at: now,
  });
  const key = traceDayKeyOf({ projectId: "project-1", day });
  await repositories.traceDays.forSource("spans").store(
    {
      projectId: "project-1",
      day,
      traceCount: 1,
      errorCount: 0,
      lastTraceAt: now,
      lastFailedTraceAt: null,
    },
    { aggregateId: key, tenantId: createTenantId("project-1"), key },
  );
  const app = await NurturingModule.create({
    dependencies: {
      users: peopleWithEmails(),
      organizations: createApiFixture<OrganizationApi>({ findHeldSignUps }, "OrganizationApi"),
    },
    config: {
      customerIoRegion: "us",
      customerIoBaseUrl: void 0,
      posthogKey: void 0,
      posthogHost: void 0,
      emailVerifiedSync: {
        enabled: false,
        scope: "list",
        userIds: [],
        maxPerRun: 1,
        laterRunsBeforeAlarm: 1,
      },
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    repositories,
    channels: { customerIo: channel, posthog: void 0 },
  });
  const tracked = () => bodies.join().includes("trace_active_day");
  return { app, tracked };
}

describe("given a usage sync that reaches the trace_active_day events", () => {
  it("sends them when nobody is held", async () => {
    const { app, tracked } = await tracedOrganization({ findHeldSignUps: async () => [] });

    await app.organizationUsageChanged({ projectId: "project-1" });

    expect(tracked()).toBe(true);
  });

  /** @scenario A failed hold read before trace_active_day fails the sync */
  it("sends none and fails the sync when their hold read fails", async () => {
    let reads = 0;
    // The group call and the member mirror read first; the third read is trace_active_day's.
    const { app, tracked } = await tracedOrganization({
      findHeldSignUps: async () => {
        if (++reads === 3) throw new Error("database unavailable");
        return [];
      },
    });

    await expect(app.organizationUsageChanged({ projectId: "project-1" })).rejects.toBeInstanceOf(
      NurturingHoldUnreadError,
    );

    expect(tracked()).toBe(false);
  });
});
