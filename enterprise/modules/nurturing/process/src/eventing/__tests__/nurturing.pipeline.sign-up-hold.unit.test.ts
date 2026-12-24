// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * Only accepted sign-ups reach Customer.io. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import type { Event, EventSubscriberDefinition } from "@langwatch/eventing";
import { createTenantId } from "@langwatch/eventing";
import {
  ORGANIZATION_SIGNED_UP_EVENT_TYPE,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { USER_CREATED_EVENT_TYPE, type UserApi } from "@langwatch/user-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryNurturingErasedUserRepository } from "../../repositories/memory/memory.nurturing-erased-user.repository.ts";
import { MemoryNurturingOrganizationMemberRepository } from "../../repositories/memory/memory.nurturing-organization-member.repository.ts";
import { unplacedMemberFacts } from "../../services/__tests__/nurturing-member-facts.test-helpers.ts";
import { peopleWithEmails } from "../../services/__tests__/nurturing-person-email.test-helpers.ts";
import { NurturingClaimedCallsDeliveryService } from "../../services/nurturing-claimed-calls-delivery.service.ts";
import { NurturingDeliveryService } from "../../services/nurturing-delivery.service.ts";
import { NurturingHeldBackService } from "../../services/nurturing-held-back.service.ts";
import { NurturingSignupAcceptedService } from "../../services/nurturing-signup-accepted.service.ts";
import { NurturingService, nurturingHoldLogger } from "../../services/nurturing.service.ts";
import { buildNurturingPipeline } from "../nurturing.pipeline.ts";

const holdLog = { errors: [] as { payload: unknown; message: string }[] };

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
    exists: async (key: string) => seen.has(key),
    release: async (key: string) => void seen.delete(key),
  };
  const channel = HttpCustomerIoChannel.create({
    config: { customerIoApiKey: "key", customerIoRegion: "us" },
    fetchFn,
  });
  const customerIo = NurturingService.create({
    users,
    channel,
    holds: { findHeldSignUps },
    heldMarks: NurturingHeldBackService.create(claims),
  });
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
      channel,
      customerIoFor: (input) =>
        NurturingService.createAccepting({ ...input, holds: { findHeldSignUps } }),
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
  return { customerIo, delivery, deliverFact, fetchFn, sent };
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

const accepted = ({ screeningId = "s_1" } = {}) =>
  fact({
    type: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
    data: { screeningId, userId: "user-1", operatorId: "user_ops", occurredAt: 91_000 },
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
  it("identifies the person when the screening is late or off", async () => {
    const { deliverFact, fetchFn } = nurturing({ findHeldSignUps: async () => [] });

    await deliverFact(created);

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

const unreadable = async (): Promise<string[]> => {
  throw new Error("database unavailable");
};

/** Lets the fire-and-forget sends settle. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("given whether a person is held cannot be read", () => {
  beforeEach(() => {
    holdLog.errors.length = 0;
    vi.spyOn(nurturingHoldLogger, "error").mockImplementation(
      ((payload: unknown, message: string) =>
        void holdLog.errors.push({ payload, message })) as typeof nurturingHoldLogger.error,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The logged lines name the path and carry no email, name or user id. */
  async function expectLoggedWithoutPerson(path: string): Promise<void> {
    await vi.waitFor(() =>
      expect(holdLog.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ payload: expect.objectContaining({ path }) }),
        ]),
      ),
    );
    const logged = JSON.stringify(holdLog.errors);
    for (const personal of ["user-1", "jane@example.com", "Jane"]) {
      expect(logged).not.toContain(personal);
    }
  }

  /** @scenario A failed hold read on a direct send sends nothing and is logged */
  it("identifies nobody when the account is created", async () => {
    const { deliverFact, fetchFn } = nurturing({ findHeldSignUps: unreadable });

    await deliverFact(created);

    expect(fetchFn).not.toHaveBeenCalled();
    await expectLoggedWithoutPerson("identify createdAt,email,first_name,name");
  });

  /** @scenario A failed hold read on a direct send sends nothing and is logged */
  it("sends no last_active_at identify and no app_active for a session", async () => {
    const { delivery, fetchFn } = nurturing({ findHeldSignUps: unreadable });

    await delivery.deliver({
      key: "session_started:e_unread",
      signal: {
        kind: "session_started",
        sourceEventId: "e_unread",
        tenantId: "user-1",
        occurredAt: 1_000,
        userId: "user-1",
        hasOrganization: true,
      },
    });
    // The two sends run without being awaited; wait for both log lines, not a fixed number of ticks.
    await vi.waitFor(() =>
      expect(holdLog.errors.map(({ payload }) => payload)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "identify last_active_at" }),
          expect.objectContaining({ path: "track app_active" }),
        ]),
      ),
    );

    expect(fetchFn).not.toHaveBeenCalled();
    expect(holdLog.errors[0]?.message).toContain("the sign-up hold could not be read");
    expect(JSON.stringify(holdLog.errors)).not.toContain("user-1");
  });

  /** @scenario A failed hold read on a direct send sends nothing and is logged */
  it("sends no seat identify or Company link when a member's role changes", async () => {
    const { delivery, fetchFn } = nurturing({ findHeldSignUps: unreadable });

    await delivery.deliver({
      key: "member_role_changed:e_seat",
      signal: {
        kind: "member_role_changed",
        sourceEventId: "e_seat",
        tenantId: "org-1",
        occurredAt: 1_000,
        userId: "user-1",
        organizationId: "org-1",
        role: "MEMBER",
        previousRole: "ADMIN",
      },
    });
    await vi.waitFor(() =>
      expect(holdLog.errors.map(({ payload }) => payload)).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "identify seat" })]),
      ),
    );

    expect(fetchFn).not.toHaveBeenCalled();
  });

  /** @scenario A failed hold read on a direct send sends nothing and is logged */
  it("does not throw to the caller of a fire-and-forget send", async () => {
    const { customerIo, fetchFn } = nurturing({ findHeldSignUps: unreadable });
    const userId = "user-1";

    await customerIo.identifyUser({ userId, traits: { seat: "admin" } });
    await customerIo.trackEvent({ userId, event: "app_active" });
    await customerIo.groupUser({ userId, groupId: "org-1" });
    await customerIo.batch([{ type: "group", userId, groupId: "org-1" }]);
    await customerIo.updatePersonOrThrow({ userId, traits: { email_verified: true } });

    expect(fetchFn).not.toHaveBeenCalled();
    expect(await customerIo.isHeld({ userId, path: "langy_first_message_seen" })).toBe(true);
    expect(await customerIo.openUserIds({ userIds: [userId], path: "uses_coding_agent" })).toEqual(
      [],
    );
  });

  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it("rejects an OrThrow send, so a claiming caller retries", async () => {
    const { customerIo, fetchFn } = nurturing({ findHeldSignUps: unreadable });

    await expect(
      customerIo.batchOrThrow([{ type: "identify", userId: "user-1", traits: {} }]),
    ).rejects.toThrow("the sign-up hold could not be read");

    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("when staff accept a held sign-up", () => {
  /** @scenario An accepted held sign-up is identified with how long it waited */
  it("identifies once and tracks signup_accepted once, though the hold is not settled", async () => {
    const { deliverFact, sent } = nurturing({ findHeldSignUps: held });

    await deliverFact(created);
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
    const { customerIo, deliverFact, sent } = nurturing({
      status: () => answer,
      findHeldSignUps: held,
    });
    await customerIo.isHeld({ userId: "user-1", path: "test" });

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

    await deliverFact(created);
    fetchFn.mockClear();
    await deliverFact(accepted());

    expect(fetchFn).not.toHaveBeenCalled();
  });

  /** @scenario An Accept greets nobody who was not waiting, or who is switched off */
  it("sends nothing for a deactivated one", async () => {
    const { customerIo, deliverFact, fetchFn } = nurturing({
      users: jane({ deactivatedAt: new Date(2_000) }),
      findHeldSignUps: held,
    });
    await customerIo.isHeld({ userId: "user-1", path: "test" });

    await deliverFact(accepted());

    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("given a held sign-up that onboards", () => {
  const signedUp = fact({
    type: ORGANIZATION_SIGNED_UP_EVENT_TYPE,
    data: {
      tenantId: "user-1",
      userId: "user-1",
      occurredAt: 1_000,
      organizationId: "org-1",
      organizationName: "Acme",
      signUpData: {},
      primaryIntent: "LLM_OPS",
    },
  });

  /** @scenario A refused signed_up is sent on the retry */
  it("fails a refused signed_up and sends it on the retry", async () => {
    let answer = 400;
    const { deliverFact, sent } = nurturing({ status: () => answer });

    await expect(deliverFact(signedUp)).rejects.toThrow("HTTP 400");
    answer = 200;
    await deliverFact(signedUp);

    expect(JSON.stringify(sent().at(-1))).toContain("signed_up");
  });
});

describe("given a held member of a coding agent's first session", () => {
  const firstSession = (sourceEventId: string) => ({
    key: `coding_agent_first_session:${sourceEventId}`,
    signal: {
      kind: "coding_agent_first_session" as const,
      sourceEventId,
      tenantId: "project-1",
      occurredAt: 1_000,
      userId: "user-2",
      projectId: "project-1",
      agentType: "claude_code",
      agentTypes: ["claude_code"],
      memberUserIds: ["user-1"],
    },
  });

  /** @scenario A one-off send is not used up while the person is held */
  it("sends uses_coding_agent on the next first session once they are free", async () => {
    let holding = true;
    const { delivery, sent } = nurturing({
      findHeldSignUps: async () => (holding ? ["user-1"] : []),
    });
    await delivery.deliver(firstSession("e_1"));

    holding = false;
    await delivery.deliver(firstSession("e_2"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(JSON.stringify(sent())).toContain("uses_coding_agent");
  });
});

describe("given a claimed signal about a held person", () => {
  /** @scenario A one-off send is not used up while the person is held */
  it("takes no claim for its calls, so they can still be sent", async () => {
    let holding = true;
    const { customerIo, sent } = nurturing({
      findHeldSignUps: async () => (holding ? ["user-1"] : []),
    });
    const taken = new Set<string>();
    const claimedCalls = NurturingClaimedCallsDeliveryService.create({
      claims: {
        claim: async (key) => !taken.has(key) && Boolean(taken.add(key)),
        exists: async (key) => taken.has(key),
        release: async (key) => void taken.delete(key),
      },
      customerIo,
      windowSeconds: 60,
    });
    const delivery = {
      deliveredClaim: "nurturing:variant",
      signal: {
        kind: "onboarding_variant_assigned" as const,
        sourceEventId: "org-1",
        tenantId: "org-1",
        occurredAt: 1_000,
        userId: "user-1",
        organizationId: "org-1",
        variant: "guided" as const,
      },
    };
    await claimedCalls.deliver(delivery);
    expect(taken.size).toBe(0);

    holding = false;
    await claimedCalls.deliver(delivery);

    expect(JSON.stringify(sent())).toContain("onboarding_variant");
  });
});
