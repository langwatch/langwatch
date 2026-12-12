/**
 * @vitest-environment node
 * organization_inbox_claim (ADR-221 v11): user's created fact settles the new account's inbox
 * against committed accounts; the newer of two is refused by id and deactivated once through the
 * outbox, whichever fact is handled first. Only the user module is a fixture.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import {
  createTenantId,
  type Event,
  type EventSubscriberDefinition,
  EventSourcing,
  InMemoryProcessStore,
  OutboxDispatcherService,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  inboxOf,
  ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import {
  USER_CREATED_EVENT_TYPE,
  USER_LIFECYCLE_EVENT_VERSION,
  type UserApi,
  type UserProfile,
} from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { InboxClaimService } from "../../services/inbox-claim.service.ts";
import { PlusAddressPolicyService } from "../../services/plus-address-policy.service.ts";
import { INBOX_CLAIM_AGGREGATE_TYPE } from "../inbox-claim.events.ts";
import { buildInboxClaimPipeline } from "../inbox-claim.pipeline.ts";
import {
  INBOX_CLAIM_DEACTIVATE_INTENT,
  INBOX_CLAIM_PROCESS_NAME,
  inboxClaimDeactivateIntentSchema,
} from "../inbox-claim.process.ts";

const LANE = "organization_inbox_claim.inboxClaimUserCreated";
const AT = Date.UTC(2026, 11, 5, 9);

type Account = { id: string; email: string; createdAt: number; deactivatedAt: Date | null };

/** Two accounts on one inbox, created in the same millisecond: the id orders them. */
function sameMoment(): Account[] {
  return [
    { id: "user_a_sam", email: "sam@mailbox.example", createdAt: AT, deactivatedAt: null },
    { id: "user_b_trial", email: "sam+trial@mailbox.example", createdAt: AT, deactivatedAt: null },
  ];
}

/** user's side as organization reads it: committed accounts, holders oldest first, then by id. */
function directory(accounts: Account[]) {
  const deactivated: string[] = [];
  const recorded: string[] = [];
  const profileOf = (account: Account): UserProfile => ({
    id: account.id,
    name: null,
    email: account.email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(account.createdAt),
    updatedAt: new Date(account.createdAt),
    lastLoginAt: null,
    deactivatedAt: account.deactivatedAt,
  });
  const accountOf = (id: string) => accounts.find((account) => account.id === id);
  const users = createApiFixture<UserApi>(
    {
      findById: async ({ id }) => {
        const account = accountOf(id);
        return account ? profileOf(account) : null;
      },
      findInboxHolders: async ({ inbox }) =>
        accounts
          .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
          .filter((account) => {
            const held = inboxOf({ email: account.email });
            return held.kind === "inbox" && held.inbox === inbox;
          })
          .map((account) => ({ userId: account.id, email: account.email, createdBy: null })),
      deactivate: async ({ id }) => {
        const account = accountOf(id);
        if (!account) throw new Error(`no account ${id}`);
        account.deactivatedAt = new Date(AT + 1_000);
        deactivated.push(id);
        return profileOf(account);
      },
      recordDeactivated: async ({ id }) => void recorded.push(id),
    },
    "UserApi",
  );
  const active = () =>
    accounts.filter((account) => account.deactivatedAt === null).map((account) => account.id);
  /** An operator reactivating the account in Ops, as user would write it. */
  const reactivate = (id: string) => {
    const account = accountOf(id);
    if (account) account.deactivatedAt = null;
  };
  return { users, deactivated, recorded, active, reactivate };
}

function created({
  userId,
  backfilled,
  actor,
}: {
  userId: string;
  backfilled?: boolean;
  actor?: { type: "user" | "system"; id: string | null };
}): Event {
  return {
    id: `evt-created-${userId}`,
    aggregateId: userId,
    aggregateType: "user_account",
    tenantId: createTenantId(userId),
    createdAt: AT,
    occurredAt: AT,
    type: USER_CREATED_EVENT_TYPE,
    version: USER_LIFECYCLE_EVENT_VERSION,
    data: {
      tenantId: userId,
      userId,
      occurredAt: AT,
      ...(backfilled === undefined ? {} : { backfilled }),
      ...(actor === undefined ? {} : { actor }),
    },
  };
}

/** The pipeline as the worker registers it; its created-fact lane and outbox delivered by hand. */
function installed({ accounts, isSaas = true }: { accounts: Account[]; isSaas?: boolean }) {
  const user = directory(accounts);
  const policy = PlusAddressPolicyService.create({
    allowlist: MemoryPlusAddressDomainRepository.create(),
    accounts: user.users,
    isSaas,
    restrictEmailAliases: false,
    licensing: createApiFixture<LicensingApi>({}, "LicensingApi"),
    allowedDomains: [],
    adminEmails: [],
  });
  const claims = InboxClaimService.create({ policy, users: user.users });
  const eventStore = EventStoreMemory.createForTesting();
  const processStore = InMemoryProcessStore.createForTesting();
  const eventing = new EventSourcing({ eventStore, processStore });
  const pipeline = buildInboxClaimPipeline({ claims });
  const intent =
    pipeline.processManagers.get(INBOX_CLAIM_PROCESS_NAME)?.config.intents[
      INBOX_CLAIM_DEACTIVATE_INTENT
    ];
  if (!intent) throw new Error("organization_inbox_claim declares no deactivate intent");
  const outbox = new OutboxDispatcherService({
    store: processStore,
    processNames: [INBOX_CLAIM_PROCESS_NAME],
    retryDelayMs: () => 0,
    handlers: {
      [INBOX_CLAIM_DEACTIVATE_INTENT]: ({ message }) =>
        intent.run(inboxClaimDeactivateIntentSchema.parse(message.payload), {
          processName: INBOX_CLAIM_PROCESS_NAME,
          projectId: message.projectId,
          processKey: message.processKey,
          tenantId: message.tenantId,
          messageKey: message.messageKey,
          attempt: 1,
        }),
    },
  });
  claims.connect(eventing.register(pipeline).commands.refuseInboxClaim);
  const lanes = new Map<string, EventSubscriberDefinition>();
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  const lane = lanes.get(LANE);
  if (!lane) throw new Error(`no ${LANE} lane mounted`);
  const deliver = (fact: Event) =>
    lane.handle(fact, { tenantId: String(fact.tenantId), aggregateId: String(fact.aggregateId) });
  const refusalsOf = (userId: string) =>
    eventStore.getEvents({
      aggregateId: userId,
      context: { tenantId: createTenantId(userId) },
      aggregateType: INBOX_CLAIM_AGGREGATE_TYPE,
    });
  const drain = () => outbox.runOnce({ now: nowEpochMs() + 1 });
  return { ...user, lane, deliver, drain, refusalsOf, close: () => eventing.close() };
}

describe("organization's inbox-claim pipeline", () => {
  describe("when two accounts on one inbox were created at the same moment", () => {
    for (const order of [
      ["user_a_sam", "user_b_trial"],
      ["user_b_trial", "user_a_sam"],
    ] as const) {
      describe(`when ${order[0]}'s created fact is handled first`, () => {
        /** @scenario "Two accounts created at the same moment on one inbox leave exactly one active" */
        it("leaves the older account active and deactivates the newer one, once", async () => {
          const claim = installed({ accounts: sameMoment() });

          await claim.deliver(created({ userId: order[0] }));
          await claim.deliver(created({ userId: order[1] }));

          await vi.waitFor(async () => {
            await claim.drain();
            expect(claim.deactivated).toEqual(["user_b_trial"]);
          });
          expect(claim.active()).toEqual(["user_a_sam"]);
          expect(claim.recorded).toEqual(["user_b_trial"]);
          expect(await claim.refusalsOf("user_a_sam")).toEqual([]);
          await claim.close();
        });
      });
    }
  });

  describe("when a new account's created fact arrives after an older account holds the inbox", () => {
    /** @scenario "The refusal names accounts by id and the domain, never an address" */
    it("records one refusal on the new account, by id and domain only", async () => {
      const claim = installed({ accounts: sameMoment() });

      await claim.deliver(created({ userId: "user_b_trial" }));

      await vi.waitFor(async () =>
        expect(await claim.refusalsOf("user_b_trial")).toEqual([
          expect.objectContaining({
            type: ORGANIZATION_INBOX_CLAIM_REFUSED_EVENT_TYPE,
            tenantId: "user_b_trial",
            aggregateId: "user_b_trial",
            data: {
              tenantId: "user_b_trial",
              userId: "user_b_trial",
              holderUserId: "user_a_sam",
              domain: "mailbox.example",
              occurredAt: expect.any(Number),
            },
          }),
        ]),
      );
      const [refusal] = await claim.refusalsOf("user_b_trial");
      expect(JSON.stringify(refusal?.data)).not.toContain("@");
      await claim.close();
    });
  });

  describe("when the same created fact is handled twice", () => {
    /** @scenario "A replayed created fact changes nothing" */
    it("reads back one refusal and deactivates the account once", async () => {
      const claim = installed({ accounts: sameMoment() });

      await claim.deliver(created({ userId: "user_b_trial" }));
      await vi.waitFor(async () => {
        await claim.drain();
        expect(claim.recorded).toEqual(["user_b_trial"]);
      });
      await claim.deliver(created({ userId: "user_b_trial" }));
      await claim.deliver(created({ userId: "user_a_sam" }));
      await claim.drain();
      await claim.drain();

      await vi.waitFor(async () => expect(await claim.refusalsOf("user_b_trial")).toHaveLength(1));
      expect(claim.deactivated).toEqual(["user_b_trial"]);
      expect(claim.recorded).toEqual(["user_b_trial"]);
      expect(claim.active()).toEqual(["user_a_sam"]);
      await claim.close();
    });
  });

  describe("when an operator reactivates the refused account and created facts arrive again", () => {
    /** @scenario "A refused account an operator reactivated stays active" */
    it("leaves it active: its refusal is already settled", async () => {
      const claim = installed({ accounts: sameMoment() });
      await claim.deliver(created({ userId: "user_b_trial" }));
      await vi.waitFor(async () => {
        await claim.drain();
        expect(claim.deactivated).toEqual(["user_b_trial"]);
      });

      claim.reactivate("user_b_trial");
      await claim.deliver(created({ userId: "user_b_trial" }));
      await claim.deliver(created({ userId: "user_a_sam" }));
      await claim.drain();
      await claim.drain();

      expect(claim.active()).toEqual(["user_a_sam", "user_b_trial"]);
      expect(claim.deactivated).toEqual(["user_b_trial"]);
      await claim.close();
    });
  });

  describe("when the inbox rule does not apply", () => {
    /** @scenario "A free inbox, an exempt domain or the self-hosted default changes nothing after the fact" */
    it("records nothing and deactivates no one on a self-hosted default", async () => {
      const claim = installed({ accounts: sameMoment(), isSaas: false });

      await claim.deliver(created({ userId: "user_b_trial" }));
      await claim.deliver(created({ userId: "user_a_sam" }));

      expect(await claim.refusalsOf("user_b_trial")).toEqual([]);
      expect(claim.active()).toEqual(["user_a_sam", "user_b_trial"]);
      await claim.close();
    });
  });

  describe("when a directory push (SCIM) minted the newer account", () => {
    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("mints no job for its created fact and leaves both accounts active", async () => {
      const claim = installed({ accounts: sameMoment() });
      const pushed = created({
        userId: "user_b_trial",
        actor: { type: "system", id: "system:scim" },
      });

      expect(claim.lane.options?.enqueue?.filter?.(pushed)).toBe(false);
      await claim.deliver(pushed);
      await claim.drain();

      expect(await claim.refusalsOf("user_b_trial")).toEqual([]);
      expect(claim.active()).toEqual(["user_a_sam", "user_b_trial"]);
      await claim.close();
    });

    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("still settles an account another person or system created", async () => {
      const claim = installed({ accounts: sameMoment() });

      await claim.deliver(
        created({ userId: "user_b_trial", actor: { type: "user", id: "user_admin" } }),
      );

      await vi.waitFor(async () => {
        await claim.drain();
        expect(claim.deactivated).toEqual(["user_b_trial"]);
      });
      await claim.close();
    });
  });

  describe("when the seed step's backfilled created fact arrives", () => {
    /** @scenario "A backfilled created fact settles nothing" */
    it("mints no job for it, and a stale job for it reads nothing", async () => {
      const claim = installed({ accounts: sameMoment() });
      const backfilled = created({ userId: "user_b_trial", backfilled: true });

      expect(claim.lane.options?.enqueue?.filter?.(backfilled)).toBe(false);
      expect(claim.lane.options?.enqueue?.filter?.(created({ userId: "user_b_trial" }))).toBe(true);
      await claim.deliver(backfilled);

      expect(await claim.refusalsOf("user_b_trial")).toEqual([]);
      expect(claim.active()).toEqual(["user_a_sam", "user_b_trial"]);
      await claim.close();
    });
  });
});
