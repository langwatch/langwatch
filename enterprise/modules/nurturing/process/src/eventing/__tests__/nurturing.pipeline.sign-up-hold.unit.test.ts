// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * Only accepted sign-ups reach Customer.io. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import type { Event, EventSubscriberDefinition } from "@langwatch/eventing";
import { createTenantId } from "@langwatch/eventing";
import { SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { USER_CREATED_EVENT_TYPE, type UserApi } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryNurturingErasedUserRepository } from "../../repositories/memory/memory.nurturing-erased-user.repository.ts";
import { MemoryNurturingOrganizationMemberRepository } from "../../repositories/memory/memory.nurturing-organization-member.repository.ts";
import { unplacedMemberFacts } from "../../services/__tests__/nurturing-member-facts.test-helpers.ts";
import { peopleWithEmails } from "../../services/__tests__/nurturing-person-email.test-helpers.ts";
import { NurturingDeliveryService } from "../../services/nurturing-delivery.service.ts";
import { NurturingSignupAcceptedService } from "../../services/nurturing-signup-accepted.service.ts";
import { NurturingService } from "../../services/nurturing.service.ts";
import { buildNurturingPipeline } from "../nurturing.pipeline.ts";

function jane({ deactivatedAt = null }: { deactivatedAt?: Date | null } = {}): UserApi {
  return createApiFixture<UserApi>({
    getProfiles: (input) =>
      peopleWithEmails({ emails: { "user-1": "jane@example.com" } }).getProfiles(input),
    findById: async () => ({
      id: "user-1",
      name: "Jane Doe",
      email: "jane@example.com",
      emailVerified: true,
      image: null,
      pendingSsoSetup: false,
      createdAt: new Date(1_000),
      updatedAt: new Date(1_000),
      lastLoginAt: null,
      deactivatedAt,
    }),
  });
}

/** Nurturing as the app composes it: every send gated but the Accept's own. */
function nurturing({
  users = jane(),
  findHeldSignUps = async () => [],
  status = () => 200,
}: {
  users?: UserApi;
  findHeldSignUps?: () => Promise<string[]>;
  status?: () => number;
} = {}) {
  const fetchFn = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(null, { status: status() }),
  );
  const seen = new Set<string>();
  const claims = {
    claim: async (key: string) => !seen.has(key) && Boolean(seen.add(key)),
    release: async (key: string) => void seen.delete(key),
  };
  const channel = HttpCustomerIoChannel.create({
    config: { customerIoApiKey: "key", customerIoRegion: "us" },
    fetchFn,
  });
  const customerIo = NurturingService.create({ users, channel, holds: { findHeldSignUps } });
  const delivery = NurturingDeliveryService.create({
    claims,
    customerIo,
    posthog: undefined,
    users,
    erasedUsers: MemoryNurturingErasedUserRepository.create(),
    memberFacts: unplacedMemberFacts(),
    members: MemoryNurturingOrganizationMemberRepository.create(),
    signupAccepted: NurturingSignupAcceptedService.create({
      claims,
      users,
      customerIoFor: ({ userId }) =>
        NurturingService.createAccepting({ channel, users, holds: { findHeldSignUps }, userId }),
      replay: { replay: async () => undefined },
    }),
  });
  const pipeline = buildNurturingPipeline({
    deliver: (input) => delivery.deliver(input),
    organizationMembers: async () => ["user-1"],
    projectOrganization: async () => "org-1",
    guidedTurnFailed: async () => undefined,
    usageReportReceived: async () => undefined,
    evaluationsCompleted: async () => undefined,
    simulationRunsFinished: async () => undefined,
    codingSessionsStored: async () => undefined,
    forgetErasedUser: async () => undefined,
    virtualKeyCreated: async () => undefined,
    keyBudgetCrossed: async () => undefined,
    keyFirstRequested: async () => undefined,
    unbudgetedSpendRecorded: async () => undefined,
    governanceSourceConnected: async () => undefined,
    governanceSourceLive: async () => undefined,
  });
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({ registerEventSubscriber: (subscriber) => void subscribers.push(subscriber) });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  const deliverFact = async (event: Event) => {
    for (const subscriber of subscribers.filter(({ eventTypes }) =>
      eventTypes.includes(event.type),
    )) {
      await subscriber.handle(event, { tenantId: event.tenantId, aggregateId: event.aggregateId });
    }
    for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const sent = () =>
    fetchFn.mock.calls.map(([, init]) =>
      typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    );
  return { customerIo, deliverFact, fetchFn, sent };
}

function fact({ type, data }: { type: string; data: Record<string, unknown> }): Event {
  return {
    id: `evt-${type}`,
    aggregateId: "user-1",
    aggregateType: "user",
    tenantId: createTenantId("user-1"),
    createdAt: 1_000,
    occurredAt: 1_000,
    type,
    version: "2026-12-04",
    data,
    idempotencyKey: `${type}:user-1`,
  } as Event;
}

const created = fact({
  type: USER_CREATED_EVENT_TYPE,
  data: { tenantId: "user-1", userId: "user-1", occurredAt: 1_000 },
});

const accepted = ({ screeningId = "s_1", wasHeld = true } = {}) =>
  fact({
    type: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
    data: { screeningId, userId: "user-1", operatorId: "user_ops", occurredAt: 91_000, wasHeld },
  });

const held = async () => ["user-1"];

describe("given a sign-up waiting on review", () => {
  /** @scenario A held sign-up reaches Customer.io with nothing */
  it("identifies nobody when the account is created", async () => {
    const { deliverFact, fetchFn } = nurturing({ findHeldSignUps: held });

    await deliverFact(created);

    expect(fetchFn).not.toHaveBeenCalled();
  });

  /** @scenario A held sign-up reaches Customer.io with nothing */
  it("sends no identify, track, group, batch or trait update through any door", async () => {
    const { customerIo, fetchFn } = nurturing({ findHeldSignUps: held });
    const userId = "user-1";

    await customerIo.identifyUser({ userId, traits: { seat: "admin" } });
    await customerIo.trackEvent({ userId, event: "signed_up" });
    await customerIo.trackEventOrThrow({ userId, event: "signed_up" });
    await customerIo.groupUser({ userId, groupId: "org-1" });
    await customerIo.batch([{ type: "group", userId, groupId: "org-1" }]);
    await customerIo.batchOrThrow([{ type: "identify", userId, traits: {} }]);
    await customerIo.updatePersonOrThrow({ userId, traits: {} });

    expect(fetchFn).not.toHaveBeenCalled();
  });

  /** @scenario A held sign-up reaches Customer.io with nothing */
  it("still sends the calls about everyone else in a batch", async () => {
    const { customerIo, sent } = nurturing({ findHeldSignUps: held });

    await customerIo.batchOrThrow([
      { type: "identify", userId: "user-1", traits: {} },
      { type: "identify", userId: "user-2", traits: {} },
    ]);

    expect(JSON.stringify(sent())).toContain("user-2");
    expect(JSON.stringify(sent())).not.toContain("user-1");
  });
});

describe("given no hold is recorded for a new account", () => {
  /** @scenario A new account nobody holds is identified at once */
  it.each([
    ["the screening is late or off", async () => []],
    [
      "the hold read fails",
      async (): Promise<string[]> => {
        throw new Error("database unavailable");
      },
    ],
  ])("identifies the person when %s", async (_case, findHeldSignUps) => {
    const { deliverFact, fetchFn } = nurturing({ findHeldSignUps });

    await deliverFact(created);

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("when staff accept a held sign-up", () => {
  /** @scenario An accepted held sign-up is identified with how long it waited */
  it("identifies once and tracks signup_accepted once, though the hold is not settled", async () => {
    const { deliverFact, sent } = nurturing({ findHeldSignUps: held });

    await deliverFact(accepted());
    await deliverFact(accepted({ screeningId: "s_2" }));

    expect(sent().flatMap((body) => body.batch)).toEqual([
      expect.objectContaining({
        type: "identify",
        userId: "user-1",
        traits: {
          email: "jane@example.com",
          name: "Jane Doe",
          first_name: "Jane",
          createdAt: 1,
          email_verified: true,
        },
      }),
      // The address goes ahead of every track.
      expect.objectContaining({ type: "identify", traits: { email: "jane@example.com" } }),
      expect.objectContaining({
        type: "track",
        userId: "user-1",
        event: "signup_accepted",
        properties: { waited_seconds: 90 },
      }),
    ]);
  });

  /** @scenario An accepted held sign-up is identified with how long it waited */
  it("fails a refused send and sends it on the retry", async () => {
    let answer = 400;
    const { deliverFact, sent } = nurturing({ status: () => answer });

    await expect(deliverFact(accepted())).rejects.toThrow("HTTP 400");
    answer = 200;
    await deliverFact(accepted());

    expect(sent().at(-1).batch).toEqual([expect.objectContaining({ event: "signup_accepted" })]);
  });
});

describe("when staff accept an account that needs no greeting", () => {
  /** @scenario An Accept greets nobody who was not waiting, or who is switched off */
  it("sends nothing for one that was never held", async () => {
    const { deliverFact, fetchFn } = nurturing();

    await deliverFact(accepted({ wasHeld: false }));

    expect(fetchFn).not.toHaveBeenCalled();
  });

  /** @scenario An Accept greets nobody who was not waiting, or who is switched off */
  it("sends nothing for a deactivated one", async () => {
    const { deliverFact, fetchFn } = nurturing({ users: jane({ deactivatedAt: new Date(2_000) }) });

    await deliverFact(accepted());

    expect(fetchFn).not.toHaveBeenCalled();
  });
});
