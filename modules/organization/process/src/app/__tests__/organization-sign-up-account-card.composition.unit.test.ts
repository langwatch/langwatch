/**
 * A door links the account it wrote to its address's sign-up card in the request (ADR-228), so
 * erasing the account finds a refusal card even when screening was off and the account is gone.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import type { EventSubscriberDefinition } from "@langwatch/eventing";
import { InMemoryProcessStore } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { USER_ERASED_EVENT_TYPE, type UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import type { MemorySignUpCardRepository } from "../../repositories/memory/memory.sign-up-card.repository.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const KIM = { userId: "user_kim", email: "kim@acme.example" };

/** The module with screening off, over memory, whose user directory finds no account at all. */
async function organizationWithErasedAccounts() {
  const users = createApiFixture<UserApi>({ findById: async () => null }, "UserApi");
  const setup = organizationModuleSetup({ users });
  const cards = setup.repositories.signUpCards as MemorySignUpCardRepository;
  const app = await OrganizationModule.create(setup);
  app.connectSignUpCard({
    recordSignUpCardEvent: {
      send: async () => undefined,
      sendBatch: async () => undefined,
      close: async () => undefined,
      waitUntilReady: async () => undefined,
    },
  });
  const subscribers = new Map<string, EventSubscriberDefinition>();
  const definition = app.signUpScreeningPipeline({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const registry = {
    registerEventSubscriber: (subscriber: EventSubscriberDefinition) =>
      void subscribers.set(subscriber.name, subscriber),
  };
  for (const projection of definition.globalProjections ?? [])
    projection.register(registry as never);
  /** Delivers user's erased fact to the worker's subscriber, as the queue would. */
  const erase = async ({ userId }: { userId: string }) => {
    await subscribers.get("signup_screening.signUpAttemptsUserErased")?.handle(
      {
        id: `event-erased-${userId}`,
        aggregateId: userId,
        aggregateType: "user",
        tenantId: "platform",
        createdAt: 1,
        occurredAt: 1,
        type: USER_ERASED_EVENT_TYPE,
        version: "2026-10-09",
        data: { tenantId: "platform", userId, occurredAt: 1 },
      } as never,
      { tenantId: "platform", aggregateId: userId } as never,
    );
  };
  return { app, cards, erase };
}

describe("OrganizationModule.linkSignUpAccount", () => {
  /** @scenario "Erasing an account finds its refusal card even when screening was off" */
  it("leaves only a tombstone when the account is erased before its created fact is handled", async () => {
    const { app, cards, erase } = await organizationWithErasedAccounts();
    await app.recordSignUpRefusal({
      email: KIM.email,
      door: "email",
      verdict: { allowed: false, reason: "domain_not_allowed" },
    });
    expect([...cards.rows.values()].map((row) => row.userId)).toEqual([null]);

    await app.linkSignUpAccount(KIM);
    await erase({ userId: KIM.userId });

    const rows = [...cards.rows.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ erased: true, email: "", details: {} });
    expect(JSON.stringify(rows)).not.toContain(KIM.email);
  });

  it("never throws to the door when the card cannot be linked", async () => {
    const setup = organizationModuleSetup();
    const app = await OrganizationModule.create(setup);

    await expect(app.linkSignUpAccount(KIM)).resolves.toBeUndefined();
  });
});
