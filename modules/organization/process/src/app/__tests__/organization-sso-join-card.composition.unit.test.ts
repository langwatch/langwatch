/**
 * @vitest-environment node
 * A join through single sign-on is a "Joined" line on the person's sign-up card (ADR-228, R14),
 * reached as identity's or auth's fact through organization's peer subscriber (ADR-179).
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { SSO_AUTO_ADDED_EVENT_TYPE, ssoAutoAddedEventDataSchema } from "@langwatch/auth-contract";
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  SSO_JOINED_EVENT_TYPE,
  SSO_JOINED_EVENT_VERSION,
  ssoJoinedEventDataSchema,
  USER_IDENTITY_AGGREGATE_TYPE,
} from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { RecordSignUpCardEventCommandData } from "../../eventing/sign-up-card.events.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import type { MemorySignUpCardRepository } from "../../repositories/memory/memory.sign-up-card.repository.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ORGANIZATION_ID = "org-acme";
const KIM = { id: "user-kim", email: "kim@acme.example" };

/** ACME, founded by its administrator; every card event lands in `cardEvents` unless `failing`. */
async function organizationWithCards({ failing = false }: { failing?: boolean } = {}) {
  const permissions = TestAuthzApi.create({
    people: [{ id: "user-admin", name: "Ana", email: "ana@acme.example" }],
  });
  const memory = MemoryOrganizationDatabase.create();
  const users = createApiFixture<UserApi>(
    {
      findById: async ({ id }) =>
        createApiFixture<UserProfile>({ id, email: KIM.email, name: "Kim" }, "UserProfile"),
    },
    "UserApi",
  );
  const setup = organizationModuleSetup({ permissions, memory, users });
  await setup.repositories.membership(permissions).createAndAssign({
    userId: "user-admin",
    orgId: ORGANIZATION_ID,
    orgName: "ACME",
    orgSlug: "acme",
    teamId: "team-1",
    teamSlug: "engineering",
    pricingModel: "SEAT_EVENT",
  });
  const cards = setup.repositories.signUpCards as MemorySignUpCardRepository;
  const app = await OrganizationModule.create(setup);
  const cardEvents: RecordSignUpCardEventCommandData[] = [];
  app.connectSignUpCard({
    recordSignUpCardEvent: {
      send: async (data: RecordSignUpCardEventCommandData) => {
        if (failing) throw new Error("card lane down");
        cardEvents.push(data);
      },
      sendBatch: async () => undefined,
      close: async () => undefined,
      waitUntilReady: async () => undefined,
    },
  });
  /** Every organisation name the person's card rows keep, from any event. */
  const keptOrganisationNames = () =>
    [...cards.rows.values()].flatMap((row) =>
      Object.values(row.details).map((details) => details.organisationName),
    );
  return { app, cardEvents, keptOrganisationNames };
}

/** Identity's and auth's pipelines as their contracts name the two join facts. */
function joinFactOwners() {
  const identity = definePipeline({
    name: "identity_stand_in",
    aggregate: defineAggregate({ type: USER_IDENTITY_AGGREGATE_TYPE }),
  })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(SSO_JOINED_EVENT_TYPE),
        data: ssoJoinedEventDataSchema,
      }),
    ])
    .build();
  const auth = definePipeline({
    name: "auth_stand_in",
    aggregate: defineAggregate({ type: "user" }),
  })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(SSO_AUTO_ADDED_EVENT_TYPE),
        data: ssoAutoAddedEventDataSchema,
      }),
    ])
    .build();
  return { identity, auth };
}

describe("given single sign-on admitted a person to ACME", () => {
  /** @scenario "A join through SSO is a line on the person's card" */
  it("puts one joined line on their card from identity's fact, naming the organisation", async () => {
    const { app, cardEvents, keptOrganisationNames } = await organizationWithCards();
    const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
    const owners = joinFactOwners();
    const identity = eventing.register(owners.identity);
    eventing.register(app.signUpCardPipeline());

    await identity.service.storeEvents(
      [
        {
          id: "event-sso-joined",
          aggregateId: KIM.id,
          aggregateType: USER_IDENTITY_AGGREGATE_TYPE,
          tenantId: createTenantId(KIM.id),
          type: SSO_JOINED_EVENT_TYPE,
          version: SSO_JOINED_EVENT_VERSION,
          createdAt: 1,
          occurredAt: 1,
          data: {
            tenantId: KIM.id,
            userId: KIM.id,
            organizationId: ORGANIZATION_ID,
            occurredAt: 1,
          },
        },
      ],
      { tenantId: createTenantId(KIM.id) },
    );

    await vi.waitFor(() => expect(cardEvents).toHaveLength(1));
    await eventing.close();
    expect(cardEvents[0]).toMatchObject({ kind: "joined" });
    expect(keptOrganisationNames()).toContain("ACME");
  });

  it("puts the same line on their card from auth's domain auto-join fact", async () => {
    const { app, cardEvents, keptOrganisationNames } = await organizationWithCards();
    const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
    const auth = eventing.register(joinFactOwners().auth);
    eventing.register(app.signUpCardPipeline());

    await auth.service.storeEvents(
      [
        {
          id: "event-sso-auto-added",
          aggregateId: KIM.id,
          aggregateType: "user",
          tenantId: createTenantId(ORGANIZATION_ID),
          type: SSO_AUTO_ADDED_EVENT_TYPE,
          version: "2026-09-29",
          createdAt: 1,
          occurredAt: 1,
          data: {
            tenantId: ORGANIZATION_ID,
            userId: KIM.id,
            organizationId: ORGANIZATION_ID,
            organizationName: "ACME",
            role: "MEMBER",
            occurredAt: 1,
          },
        },
      ],
      { tenantId: createTenantId(ORGANIZATION_ID) },
    );

    await vi.waitFor(() => expect(cardEvents).toHaveLength(1));
    await eventing.close();
    expect(cardEvents[0]).toMatchObject({ kind: "joined" });
    expect(keptOrganisationNames()).toContain("ACME");
  });

  it("throws when the card write fails, so the lane redelivers the fact", async () => {
    const { app } = await organizationWithCards({ failing: true });

    await expect(
      app.recordSsoJoin({ userId: KIM.id, organizationId: ORGANIZATION_ID }),
    ).rejects.toThrow("card lane down");
  });

  it("records nothing for an organisation that is gone", async () => {
    const { app, cardEvents } = await organizationWithCards();

    await app.recordSsoJoin({ userId: KIM.id, organizationId: "org-gone" });

    expect(cardEvents).toHaveLength(0);
  });
});
