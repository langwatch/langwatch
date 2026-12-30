/**
 * The refused fact's path from organization to account-suspension (ADR-223): the peer
 * subscriber hears it and switches the founder off once. Spec: specs/auth/sign-up-screening.feature
 */
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
  signUpScreeningRefusedEventDataSchema,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { AccountSuspensionModule } from "../../app/account-suspension.app.ts";
import { SuspensionWorld } from "../../services/__tests__/support/suspension-world.ts";
import { accountSuspensionSignUpRefusalEventing } from "../account-suspension-sign-up-refusal.pipeline.ts";

const SAM = "user_sam";
const PLATFORM = createTenantId("platform");

/** organization's side, as far as this peer sees it: the refused fact on its screening. */
function organizationStandIn() {
  return definePipeline({
    name: "signup_screening",
    aggregate: defineAggregate({ type: "signup_screening" }),
  })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(SIGN_UP_SCREENING_REFUSED_EVENT_TYPE),
        data: signUpScreeningRefusedEventDataSchema,
      }),
    ])
    .build();
}

function refusedFact(id: string) {
  return {
    id,
    aggregateId: "screening_1",
    aggregateType: "signup_screening",
    tenantId: PLATFORM,
    type: SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
    version: "2026-12-06",
    createdAt: 1,
    occurredAt: 1,
    data: { screeningId: "screening_1", userId: SAM, occurredAt: 1 },
  } as const;
}

describe("given organization records that the screening refused Sam's company", () => {
  /** @scenario "A refused company switches the account off through ADR-209's suspension, as the sign-up screening" */
  it("suspends Sam once from the peer subscriber, however often the fact arrives", async () => {
    const world = new SuspensionWorld()
      .addUser(SAM)
      .addOrganization("org_sam", { members: [SAM], projects: ["project_sam"] });
    world.waitingOnReview.add(SAM);
    const service = world.service();
    const suspendForRefusedCompany = vi.fn((input: { userId: string; screeningId: string }) =>
      service.suspendForRefusedCompany(input),
    );
    const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
    const organization = eventing.register(organizationStandIn());
    eventing.register(
      accountSuspensionSignUpRefusalEventing.build({
        participation: "consume",
        repositories: { suspensions: world.repository },
        app: createApiFixture<AccountSuspensionModule>({ suspendForRefusedCompany }),
        processStore: InMemoryProcessStore.createForTesting(),
      }),
    );

    await organization.service.storeEvents([refusedFact("event-refused-1")], {
      tenantId: PLATFORM,
    });
    await vi.waitFor(() => expect(suspendForRefusedCompany).toHaveBeenCalledTimes(1));
    await organization.service.storeEvents([refusedFact("event-refused-2")], {
      tenantId: PLATFORM,
    });
    await vi.waitFor(() => expect(suspendForRefusedCompany).toHaveBeenCalledTimes(2));

    expect(suspendForRefusedCompany).toHaveBeenCalledWith({
      userId: SAM,
      screeningId: "screening_1",
    });
    expect(await world.repository.findForUser({ userId: SAM })).toHaveLength(1);
    expect(world.deactivatedBy).toHaveLength(1);
    await eventing.close();
  });
});
