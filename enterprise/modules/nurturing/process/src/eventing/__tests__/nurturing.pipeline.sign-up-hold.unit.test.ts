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
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryNurturingErasedUserRepository } from "../../repositories/memory/memory.nurturing-erased-user.repository.ts";
import { MemoryNurturingOrganizationMemberRepository } from "../../repositories/memory/memory.nurturing-organization-member.repository.ts";
import { resetCache } from "../../rules/nurturing-activity-tracking-service.rules.ts";
import { unplacedMemberFacts } from "../../services/__tests__/nurturing-member-facts.test-helpers.ts";
import { peopleWithEmails } from "../../services/__tests__/nurturing-person-email.test-helpers.ts";
import { NurturingClaimedCallsDeliveryService } from "../../services/nurturing-claimed-calls-delivery.service.ts";
import { NurturingDeliveryService } from "../../services/nurturing-delivery.service.ts";
import { NurturingHeldBackService } from "../../services/nurturing-held-back.service.ts";
import { NurturingSignupAcceptedService } from "../../services/nurturing-signup-accepted.service.ts";
import { NurturingHoldUnreadError, NurturingService } from "../../services/nurturing.service.ts";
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
  claimed = new Set<string>(),
}: {
  users?: UserApi;
  findHeldSignUps?: (input: { userIds: string[] }) => Promise<string[]>;
  status?: () => number;
  claimed?: Set<string>;
} = {}) {
  const fetchFn = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(null, { status: status() }),
  );
  const seen = claimed;
  const claims = {
    claim: async (key: string) => !seen.has(key) && Boolean(seen.add(key)),
    exists: async (key: string) => seen.has(key),
    release: async (key: string) => void seen.delete(key),
    confirm: async () => undefined,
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
    logger: { error: (payload, message) => void holdLog.errors.push({ payload, message }) },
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
      holds: { findHeldSignUps },
      customerIoFor: (input) =>
        NurturingService.createAccepting({ ...input, holds: { findHeldSignUps } }),
      replay: { replay: async () => undefined },
    }),
  });
  const pipeline = buildNurturingPipeline({
    deliver: (input) => delivery.deliver(input),
    organizationMembers: async () => ["user-1"],
    organizationAdmins: async () => ["user-1"],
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

/** A hold organization settles once the accepted fact is out, as its Accept does. */
function settling() {
  let active = true;
  return {
    read: async () => (active ? ["user-1"] : []),
    settle: () => void (active = false),
  };
}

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
    // app_active is debounced per person across the whole run.
    resetCache();
  });

  /** The line names the path, the person and the error's class: never their email, name or cause. */
  async function expectLoggedByIdOnly(path: string): Promise<void> {
    await vi.waitFor(() =>
      expect(holdLog.errors.map(({ payload }) => payload)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path, userId: "user-1", errorName: "Error" }),
        ]),
      ),
    );
    const logged = JSON.stringify(holdLog.errors);
    for (const personal of ["jane@example.com", "Jane", "database unavailable"]) {
      expect(logged).not.toContain(personal);
    }
  }

  /** @scenario A failed hold read on a direct send sends nothing and is logged */
  it("identifies nobody when the account is created", async () => {
    const { deliverFact, fetchFn } = nurturing({ findHeldSignUps: unreadable });

    await deliverFact(created);

    expect(fetchFn).not.toHaveBeenCalled();
    await expectLoggedByIdOnly("identify createdAt,email,first_name,name");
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
    await expectLoggedByIdOnly("track app_active");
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
    await expectLoggedByIdOnly("identify seat");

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
    await expect(
      customerIo.updatePersonOrThrow({ userId, traits: { email_verified: true } }),
    ).resolves.toBe(false);

    expect(fetchFn).not.toHaveBeenCalled();
    await expectLoggedByIdOnly("identify email_verified");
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
    ).rejects.toBeInstanceOf(NurturingHoldUnreadError);

    expect(fetchFn).not.toHaveBeenCalled();
  });

  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it("rejects the retrying hold check with the same error, logged once", async () => {
    const { customerIo } = nurturing({ findHeldSignUps: unreadable });

    await expect(
      customerIo.isHeldOrThrow({ userId: "user-1", organizationId: "org-1", path: "signed_up" }),
    ).rejects.toBeInstanceOf(NurturingHoldUnreadError);

    expect(holdLog.errors.map(({ payload }) => payload)).toEqual([
      { path: "signed_up", userId: "user-1", organizationId: "org-1", errorName: "Error" },
    ]);
  });

  const langySeen = (sourceEventId: string) => ({
    key: `langy_first_message_seen:${sourceEventId}`,
    signal: {
      kind: "langy_first_message_seen" as const,
      sourceEventId,
      tenantId: "project-1",
      occurredAt: 1_000,
      userId: "user-1",
      projectId: "project-1",
    },
  });

  const codingSession = (sourceEventId: string) => ({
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

  /** @scenario A one-time send dropped on a failed hold read is sent by a later fact */
  it("fails a once-only send's delivery without claiming it", async () => {
    const claimed = new Set<string>();
    const { delivery, fetchFn } = nurturing({ findHeldSignUps: unreadable, claimed });

    await expect(delivery.deliver(langySeen("e_1"))).rejects.toThrow("could not be read");
    await settle();

    expect(fetchFn).not.toHaveBeenCalled();
    await expectLoggedByIdOnly("once-only langy_first_message_seen");
    expect([...claimed].filter((key) => key.startsWith("nurturing:once:"))).toEqual([]);
  });

  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it("fails the first coding-agent session with its claim free, and a retry sends it once", async () => {
    const claimed = new Set<string>();
    let down = true;
    const { delivery, sent } = nurturing({
      findHeldSignUps: async () => (down ? unreadable() : []),
      claimed,
    });

    await expect(delivery.deliver(codingSession("e_1"))).rejects.toThrow(NurturingHoldUnreadError);
    await settle();
    expect(sent()).toEqual([]);
    expect([...claimed]).toEqual([]);

    down = false;
    await delivery.deliver(codingSession("e_1"));
    await delivery.deliver(codingSession("e_1"));
    await settle();

    const tracks = sent()
      .flatMap((body) => body.batch ?? [body])
      .filter((call) => call.event === "coding_agent_first_session");
    expect(tracks).toHaveLength(1);
  });

  /** A hold read that fails once, on the given read of `userId`. */
  const failingOnRead = (nth: number, userId: string) => {
    let reads = 0;
    return async (input?: { userIds: string[] }): Promise<string[]> => {
      if (input?.userIds.includes(userId) && ++reads === nth)
        throw new Error("database unavailable");
      return [];
    };
  };

  /** @scenario A one-time send dropped on a failed hold read is sent by a later fact */
  it("gives back a once-only claim when the send's own hold read fails", async () => {
    // The first read is asked before the claim, the second by the send itself.
    const { delivery, sent } = nurturing({ findHeldSignUps: failingOnRead(2, "user-1") });

    // A once-per-person send that fails fails its delivery, so its job retries (as for a 503).
    await expect(delivery.deliver(langySeen("e_1"))).rejects.toThrow(NurturingHoldUnreadError);
    await settle();
    expect(sent()).toEqual([]);

    await delivery.deliver(langySeen("e_2"));
    await settle();
    expect(JSON.stringify(sent())).toContain("saw_langy_first_message");
  });

  /** @scenario A one-time send dropped on a failed hold read is sent by a later fact */
  it("gives back the coding-agent claim when the send's own hold read fails", async () => {
    // Reads of the member: their first-session traits, the claim's gate, then the send itself.
    const { delivery, sent } = nurturing({ findHeldSignUps: failingOnRead(3, "user-1") });

    await delivery.deliver(codingSession("e_1"));
    await settle();
    expect(JSON.stringify(sent())).not.toContain("uses_coding_agent");

    await delivery.deliver(codingSession("e_2"));
    await settle();
    expect(JSON.stringify(sent())).toContain("uses_coding_agent");
  });
});

describe("when staff accept a held sign-up", () => {
  /** @scenario An accepted held sign-up is identified with how long it waited */
  it("identifies once and tracks signup_accepted once, once the hold is settled", async () => {
    const hold = settling();
    const { deliverFact, sent } = nurturing({ findHeldSignUps: hold.read });

    await deliverFact(created);
    hold.settle();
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
    const hold = settling();
    const { customerIo, deliverFact, sent } = nurturing({
      status: () => answer,
      findHeldSignUps: hold.read,
    });
    await customerIo.isHeld({ userId: "user-1", path: "test" });
    hold.settle();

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
    const hold = settling();
    const { customerIo, deliverFact, fetchFn } = nurturing({
      users: jane({ deactivatedAt: new Date(2_000) }),
      findHeldSignUps: hold.read,
    });
    await customerIo.isHeld({ userId: "user-1", path: "test" });
    hold.settle();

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
        confirm: async () => undefined,
      },
      customerIo,
    });
    const delivery = {
      deliveredClaim: "nurturing:variant",
      windowSeconds: 60,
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

describe("given the hold is settled as a claimed call's flag is marked", () => {
  /** @scenario A send marked held back as the Accept settles is still sent once */
  it("sends the call with its flag and leaves no flag mark", async () => {
    let holding = true;
    const { customerIo, sent } = nurturing({
      findHeldSignUps: async () => (holding ? ["user-1"] : []),
    });
    const taken = new Set<string>();
    const flagMark = "nurturing:held_back:flag:has_governance_source:user-1:org-1";
    const claimedCalls = NurturingClaimedCallsDeliveryService.create({
      claims: {
        claim: async (key) => {
          // The Accept settles and replays here, before the flag is marked.
          if (key === flagMark) holding = false;
          return !taken.has(key) && Boolean(taken.add(key));
        },
        exists: async (key) => taken.has(key),
        release: async (key) => void taken.delete(key),
        confirm: async () => undefined,
      },
      customerIo,
    });

    await claimedCalls.deliver({
      deliveredClaim: "nurturing:governance_source_connected:source-1:connected",
      windowSeconds: 60,
      signal: {
        kind: "governance_source_connected",
        sourceEventId: "source-1:connected",
        tenantId: "org-1",
        occurredAt: 1_000,
        userId: "user-1",
        organizationId: "org-1",
        sourceId: "source-1",
        sourceType: "otel",
      },
    });

    expect(sent().flatMap((body) => body.batch)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "group",
          traits: expect.objectContaining({ has_governance_source: true }),
        }),
      ]),
    );
    expect(taken.has(flagMark)).toBe(false);
  });
});

describe("given a join whose first hold read works and whose second fails", () => {
  const join = {
    key: "invite_accepted:invite-1",
    signal: {
      kind: "invite_accepted" as const,
      sourceEventId: "invite-1",
      tenantId: "org-1",
      occurredAt: Date.UTC(2026, 10, 10),
      userId: "user-1",
      organizationId: "org-1",
      organizationName: "Acme",
    },
  };

  /** @scenario A join whose second hold read fails is retried, not dropped */
  it("fails the delivery, and the retry tracks joined_organization once", async () => {
    let reads = 0;
    const { delivery, sent } = nurturing({
      findHeldSignUps: async () => {
        reads += 1;
        if (reads === 2) throw new Error("database unavailable");
        return [];
      },
    });
    const joinedOrganizations = () =>
      sent()
        .flatMap((body) => body.batch ?? [body])
        .filter(({ event }: { event?: string }) => event === "joined_organization");

    await expect(delivery.deliver(join)).rejects.toBeInstanceOf(NurturingHoldUnreadError);
    await delivery.deliver(join);
    await settle();

    expect(joinedOrganizations()).toHaveLength(1);
  });
});

describe("given the hold cannot be read for a first trace or a join", () => {
  const deliveries = {
    "first trace": {
      key: "first_trace_integrated:first-1",
      sends: "first_trace_integrated",
      signal: {
        kind: "first_trace_integrated" as const,
        sourceEventId: "first-1",
        tenantId: "project-1",
        occurredAt: 1_000,
        userId: "user-1",
        projectId: "project-1",
        sdkLanguage: "python",
        sdkFramework: "unknown",
      },
    },
    "invite join": {
      key: "invite_accepted:invite-2",
      sends: "joined_via_invite",
      signal: {
        kind: "invite_accepted" as const,
        sourceEventId: "invite-2",
        tenantId: "org-1",
        occurredAt: Date.UTC(2026, 10, 10),
        userId: "user-1",
        organizationId: "org-1",
        organizationName: "Acme",
      },
    },
    "SSO join": {
      key: "sso_auto_added:sso-1",
      sends: "joined_via_sso",
      signal: {
        kind: "sso_auto_added" as const,
        sourceEventId: "sso-1",
        tenantId: "org-1",
        occurredAt: Date.UTC(2026, 10, 10),
        userId: "user-1",
        organizationId: "org-1",
        organizationName: "Acme",
      },
    },
  };
  const occurrences = ({ sent, event }: { sent: unknown[]; event: string }) =>
    JSON.stringify(sent).split(`"event":"${event}"`).length - 1;

  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it.each(Object.values(deliveries))(
    "fails $key with nothing sent, and the retry sends it once",
    async ({ sends, ...delivered }) => {
      let broken = true;
      const { delivery, fetchFn, sent } = nurturing({
        findHeldSignUps: async () => (broken ? unreadable() : []),
      });

      await expect(delivery.deliver(delivered)).rejects.toBeInstanceOf(NurturingHoldUnreadError);
      await settle();
      expect(fetchFn).not.toHaveBeenCalled();

      broken = false;
      await delivery.deliver(delivered);
      await settle();

      expect(occurrences({ sent: sent(), event: sends })).toBe(1);
    },
  );

  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it.each([deliveries["invite join"], deliveries["SSO join"]])(
    "retries $key when only the read for its own send fails",
    async ({ sends, ...delivered }) => {
      let broken = true;
      // Fails only once joined_organization is out, so the failing read is the join's own send's.
      const { delivery, sent } = nurturing({
        findHeldSignUps: async () => (broken && sent().length > 0 ? unreadable() : []),
      });

      await expect(delivery.deliver(delivered)).rejects.toBeInstanceOf(NurturingHoldUnreadError);
      await settle();
      expect(occurrences({ sent: sent(), event: sends })).toBe(0);

      broken = false;
      await delivery.deliver(delivered);
      await settle();

      expect(occurrences({ sent: sent(), event: sends })).toBe(1);
      expect(occurrences({ sent: sent(), event: "joined_organization" })).toBe(1);
    },
  );
});
