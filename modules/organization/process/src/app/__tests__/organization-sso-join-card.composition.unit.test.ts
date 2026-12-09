/**
 * A join through single sign-on is a "Joined" line on the person's sign-up card (ADR-228, R14).
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import type { RecordSignUpCardEventCommandData } from "../../eventing/sign-up-card.events.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import type { MemorySignUpCardRepository } from "../../repositories/memory/memory.sign-up-card.repository.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ORGANIZATION_ID = "org-acme";

/** ACME, founded by its administrator, with every sign-up card event collected. */
async function organizationWithCards() {
  const permissions = TestAuthzApi.create({
    people: [{ id: "user-admin", name: "Ana", email: "ana@acme.example" }],
  });
  const memory = MemoryOrganizationDatabase.create();
  const setup = organizationModuleSetup({ permissions, memory });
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
      send: async (data: RecordSignUpCardEventCommandData) => void cardEvents.push(data),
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

describe("OrganizationModule.announceSsoJoin", () => {
  /** @scenario "A join through SSO is a line on the person's card" */
  it("lands one joined event on the person's card, naming the organisation", async () => {
    const { app, cardEvents, keptOrganisationNames } = await organizationWithCards();

    await app.announceSsoJoin({
      userId: "user-kim",
      userEmail: "kim@acme.example",
      organizationId: ORGANIZATION_ID,
    });

    expect(cardEvents).toHaveLength(1);
    expect(cardEvents[0]).toMatchObject({ kind: "joined" });
    expect(keptOrganisationNames()).toContain("ACME");
  });

  it("records nothing and never throws for an organisation that is gone", async () => {
    const { app, cardEvents } = await organizationWithCards();

    await expect(
      app.announceSsoJoin({
        userId: "user-kim",
        userEmail: "kim@acme.example",
        organizationId: "org-gone",
      }),
    ).resolves.toBeUndefined();

    expect(cardEvents).toHaveLength(0);
  });
});
