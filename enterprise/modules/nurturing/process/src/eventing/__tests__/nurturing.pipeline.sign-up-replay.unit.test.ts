// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 *
 * What an Accept sends for a held sign-up. @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { SSO_AUTO_ADDED_EVENT_TYPE } from "@langwatch/auth-contract";
import type { Event, EventSubscriberDefinition } from "@langwatch/eventing";
import { createTenantId } from "@langwatch/eventing";
import type * as observability from "@langwatch/observability";
import {
  INVITE_ACCEPTED_EVENT_TYPE,
  ORGANIZATION_SIGNED_UP_EVENT_TYPE,
  type OrganizationApi,
  type OrganizationUserRole,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  type SignUpMembership,
} from "@langwatch/organization-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { USER_CREATED_EVENT_TYPE, type UserApi } from "@langwatch/user-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NurturingModule } from "../../app/nurturing.app.ts";
import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import { peopleWithEmails } from "../../services/__tests__/nurturing-person-email.test-helpers.ts";
import { NurturingHoldUnreadError } from "../../services/nurturing.service.ts";

type Call = Record<string, any>;

const { usageWarn } = vi.hoisted(() => ({ usageWarn: vi.fn() }));
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  return {
    ...actual,
    createLogger: (name: string) =>
      name === "langwatch:nurturing:sign-up-current-traits"
        ? { warn: usageWarn }
        : actual.createLogger(name),
  };
});

const membership: SignUpMembership = {
  organizationId: "org-1",
  organizationName: "Acme",
  role: "ADMIN",
  signUpData: { yourRole: "Engineer", companySize: "1-10", notAnAnswer: "x" },
  primaryIntent: "LLM_OPS",
};

type Repositories = ReturnType<typeof MemoryNurturingRepositories.create>;

/** The module as the app composes it, with a hold the test lifts. */
async function world({
  memberships = [],
  organizationIdsForMember = async () => [],
  paths = ["llmops"],
}: {
  memberships?: SignUpMembership[];
  organizationIdsForMember?: OrganizationApi["organizationIdsForMember"];
  paths?: Awaited<ReturnType<OrganizationApi["readGuidedOnboardingState"]>>["state"]["paths"];
} = {}) {
  const hold = { active: true };
  const fetchFn = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) => new Response(null),
  );
  const users = createApiFixture<UserApi>({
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
      deactivatedAt: null,
    }),
  });
  const organizations = createApiFixture<OrganizationApi>({
    findHeldSignUps: async () => (hold.active ? ["user-1"] : []),
    findSignUpMemberships: async () => memberships,
    organizationIdsForMember,
    getAllMembers: async () => [],
    readGuidedOnboardingState: async () => ({
      variant: "guided",
      state: { paths, donePaths: [] },
    }),
  });
  const repositories = MemoryNurturingRepositories.create();
  const module = await NurturingModule.create({
    channels: {
      posthog: void 0,
      customerIo: HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "key", customerIoRegion: "us" },
        fetchFn,
      }),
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
    dependencies: { users, organizations },
    repositories,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });
  const pipeline = module.pipeline();
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({ registerEventSubscriber: (subscriber) => void subscribers.push(subscriber) });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  const settle = async () => {
    for (let tick = 0; tick < 5; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const deliver = async ({
    type,
    data,
    deliveryAttempt,
  }: {
    type: string;
    data: Record<string, unknown>;
    deliveryAttempt?: number;
  }) => {
    const event = {
      id: `evt-${type}`,
      aggregateId: "user-1",
      aggregateType: "user",
      tenantId: createTenantId("user-1"),
      createdAt: 1_000,
      occurredAt: 1_000,
      type,
      version: "2026-12-04",
      data: { userId: "user-1", occurredAt: 1_000, ...data },
      idempotencyKey: `${type}:user-1`,
    } as Event;
    for (const subscriber of subscribers.filter(({ eventTypes }) => eventTypes.includes(type))) {
      await subscriber.handle(event, {
        tenantId: event.tenantId,
        aggregateId: event.aggregateId,
        deliveryAttempt,
      });
    }
    await settle();
  };
  const sent = (): Call[] =>
    fetchFn.mock.calls.flatMap(([, init]) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      return body.batch ?? [body];
    });
  const acceptedFact = ({
    screeningId = "s_1",
    occurredAt = 91_000,
    deliveryAttempt,
  }: { screeningId?: string; occurredAt?: number; deliveryAttempt?: number } = {}) =>
    deliver({
      deliveryAttempt,
      type: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
      data: { screeningId, operatorId: "user_ops", occurredAt },
    });
  /** Staff's Accept once organization settled it: the hold is lifted when the fact lands. */
  const accept = async (input: Parameters<typeof acceptedFact>[0] = {}) => {
    hold.active = false;
    await acceptedFact(input);
  };
  const onboard = () =>
    deliver({
      type: ORGANIZATION_SIGNED_UP_EVENT_TYPE,
      data: {
        tenantId: "user-1",
        organizationId: "org-1",
        organizationName: "Acme",
        signUpData: membership.signUpData,
        primaryIntent: "LLM_OPS",
      },
    });
  return {
    accept,
    acceptedFact,
    deliver,
    fetchFn,
    hold,
    module,
    onboard,
    organizations,
    repositories,
    sent,
    settle,
    subscribers,
  };
}

/**
 * Each call by what it says, in the order sent, without the address-only identify that goes
 * ahead of every track.
 */
const names = (calls: Call[]) => meaningful(calls).map((call) => call.event ?? call.type);
const meaningful = (calls: Call[]) =>
  calls.filter(
    (call, index) =>
      index === 0 || call.type !== "identify" || Object.keys(call.traits).join() !== "email",
  );

describe("given a held sign-up that onboarded", () => {
  /** @scenario An Accept sends what was held back about an onboarded sign-up, in order */
  it("sends the person, the organization, signed_up and signup_accepted, each once", async () => {
    const { accept, deliver, fetchFn, onboard, sent } = await world({
      memberships: [membership],
    });
    await deliver({ type: USER_CREATED_EVENT_TYPE, data: { tenantId: "user-1" } });
    await onboard();
    expect(fetchFn).not.toHaveBeenCalled();

    await accept();

    const calls = meaningful(sent());
    expect(names(calls)).toEqual([
      "identify",
      "identify",
      "identify",
      "group",
      "signed_up",
      "identify",
      "signup_accepted",
    ]);
    expect(calls[1]?.traits).toMatchObject({ onboarding_primary_path: "llmops" });
    expect(calls[2]?.traits).toMatchObject({ role: "Engineer", createdAt: 1 });
    expect(calls[3]).toMatchObject({ groupId: "org-1", traits: { name: "Acme", plan: "free" } });
    expect(calls[4]?.properties).toEqual({
      yourRole: "Engineer",
      companySize: "1-10",
      primary_intent: "llm_ops",
    });
  });

  /** @scenario A repeated Accept sends nothing new */
  it("sends nothing more for a second or redelivered acceptance", async () => {
    const { accept, onboard, sent } = await world({ memberships: [membership] });
    await onboard();
    await accept();
    const first = sent().length;

    await accept();
    await accept({ screeningId: "s_2" });

    expect(sent()).toHaveLength(first);
  });
});

describe("given the accepted fact lands before organization settles the hold", () => {
  /** @scenario An Accept that lands before its hold is settled waits for the settlement */
  it("rejects and sends nothing while held, then sends everything once the hold is lifted", async () => {
    const { acceptedFact, hold, onboard, sent } = await world({ memberships: [membership] });
    await onboard();

    await expect(acceptedFact()).rejects.toThrow("the sign-up hold is not settled yet");
    expect(sent()).toEqual([]);

    hold.active = false;
    await acceptedFact();

    expect(names(sent())).toEqual([
      "identify",
      "identify",
      "identify",
      "group",
      "signed_up",
      "identify",
      "signup_accepted",
    ]);
  });

  /** @scenario An Accept pressed again after its retries ran out sends the whole replay */
  it("sends the whole replay on a second Accept once every retry of the first has failed", async () => {
    const { acceptedFact, hold, onboard, sent } = await world({ memberships: [membership] });
    await onboard();
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(acceptedFact()).rejects.toThrow("the sign-up hold is not settled yet");
    }
    expect(sent()).toEqual([]);

    // The second Accept settles the hold and publishes the fact again.
    hold.active = false;
    await acceptedFact({ occurredAt: 95_000 });

    expect(names(sent()).filter((name) => name === "signed_up")).toHaveLength(1);
    expect(names(sent()).filter((name) => name === "signup_accepted")).toHaveLength(1);
    expect(names(sent()).at(-1)).toBe("signup_accepted");
  });
});

/** Staff's Accept runs to the end the moment `mark` is about to be written: after its hold read. */
function acceptWhileMarking({
  repositories,
  accept,
  mark,
}: Readonly<{ repositories: Repositories; accept: () => Promise<void>; mark: string }>) {
  const claim = repositories.claims.claim.bind(repositories.claims);
  let raced = false;
  vi.spyOn(repositories.claims, "claim").mockImplementation(async (key, ttlSeconds) => {
    if (key === mark && !raced) {
      raced = true;
      await accept();
    }
    return claim(key, ttlSeconds);
  });
}

describe("given the hold is settled between a send's hold read and its held mark", () => {
  /** @scenario A send marked held back as the Accept settles is still sent once */
  it("sends signed_up itself, under the replay's message id, and leaves no mark", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    const mark = "nurturing:held_back:signed_up:user-1:org-1";
    acceptWhileMarking({ repositories, accept, mark });

    await onboard();

    expect(sent().filter((call) => call.event === "signed_up")).toEqual([
      expect.objectContaining({ messageId: "signed_up:user-1:org-1" }),
    ]);
    expect(names(sent())).toContain("signup_accepted");
    await expect(repositories.claims.exists(mark)).resolves.toBe(false);
  });

  /** @scenario A send marked held back as the Accept settles is still sent once */
  it("sends joined_organization itself, under its fixed message id, and leaves no mark", async () => {
    const { accept, deliver, repositories, sent } = await world({
      memberships: [{ ...membership, role: "MEMBER" }],
    });
    const mark = "nurturing:held_back:invite_accepted:user-1:org-1";
    acceptWhileMarking({ repositories, accept, mark });

    await deliver({
      type: INVITE_ACCEPTED_EVENT_TYPE,
      data: {
        tenantId: "user-1",
        organizationId: "org-1",
        organizationName: "Acme",
        inviteId: "invite-1",
        role: "MEMBER",
        occurredAt: Date.UTC(2026, 11, 1),
      },
    });

    expect(sent().filter((call) => call.event === "joined_organization")).toEqual([
      expect.objectContaining({ messageId: "joined_organization:user-1:org-1" }),
    ]);
    await expect(repositories.claims.exists(mark)).resolves.toBe(false);
  });
});

describe("given an Accept's job that hangs past its lease", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario A hung Accept does not block a later one, and both send under the same ids */
  it("lets a second job replay everything, each track under the first job's message id", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const invited = { ...membership, organizationId: "org-2", organizationName: "Beta" };
    const { acceptedFact, deliver, fetchFn, hold, onboard, sent } = await world({
      memberships: [membership, { ...invited, role: "MEMBER" }],
    });
    await onboard();
    await deliver({
      type: INVITE_ACCEPTED_EVENT_TYPE,
      data: {
        tenantId: "user-1",
        organizationId: "org-2",
        organizationName: "Beta",
        inviteId: "invite-1",
        role: "MEMBER",
        occurredAt: Date.UTC(2026, 11, 1),
      },
    });
    hold.active = false;
    let resume = () => {};
    const hung = new Promise<void>((entered) => {
      fetchFn.mockImplementationOnce(async () => {
        entered();
        await new Promise<void>((resolve) => {
          resume = () => resolve();
        });
        return new Response(null);
      });
    });
    const occurredAt = Date.UTC(2026, 11, 2);

    const first = acceptedFact({ occurredAt });
    await hung;
    vi.setSystemTime(Date.now() + 121_000);
    await acceptedFact({ screeningId: "s_2", occurredAt });
    resume();
    await first;

    const tracks = sent().filter((call) => call.type === "track");
    for (const event of [
      "signed_up",
      "joined_via_invite",
      "joined_organization",
      "signup_accepted",
    ]) {
      const ids = tracks.filter((call) => call.event === event).map((call) => call.messageId);
      expect({ event, ids }).toEqual({ event, ids: [ids[0], ids[0]] });
      expect(ids[0]).toEqual(expect.any(String));
    }
  });
});

/** An accepted fact as organization records it: on its screening, one event per Accept. */
const acceptedEvent = ({ id, occurredAt }: { id: string; occurredAt: number }) =>
  ({
    id,
    aggregateId: "s_1",
    aggregateType: "sign_up_screening",
    tenantId: createTenantId("platform"),
    createdAt: occurredAt,
    occurredAt,
    type: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
    version: "2026-12-04",
    data: { screeningId: "s_1", userId: "user-1", operatorId: "user_ops", occurredAt },
    idempotencyKey: "s_1:accepted",
  }) as Event;

/**
 * The queue's groups, transcribed: the lane's own group key, else the event's aggregate. A job
 * whose every attempt failed blocks its group, and a later job in it waits behind.
 */
function groupQueue({
  lane,
  settle,
}: {
  lane: EventSubscriberDefinition<Event>;
  settle: () => Promise<void>;
}) {
  const blocked = new Set<string>();
  const groupOf = (event: Event) =>
    lane.options?.groupKeyFn?.(event) ?? `${event.aggregateType}:${event.aggregateId}`;
  return {
    async run(event: Event, { attempts = 1 } = {}): Promise<"done" | "blocked" | "waiting"> {
      const group = groupOf(event);
      if (blocked.has(group)) return "waiting";
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          await lane.handle(event, { tenantId: event.tenantId, aggregateId: event.aggregateId });
          await settle();
          return "done";
        } catch {
          // Retried until its attempts run out.
        }
      }
      blocked.add(group);
      return "blocked";
    },
  };
}

describe("given an Accept whose job blocked its queue group", () => {
  /** @scenario A second Accept is sent while the first one's job is blocked */
  it("runs a second Accept on the same screening in its own group and sends the whole replay", async () => {
    const { hold, onboard, sent, settle, subscribers } = await world({
      memberships: [membership],
    });
    await onboard();
    const lane = subscribers.find(({ eventTypes }) =>
      eventTypes.includes(SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE),
    );
    const queue = groupQueue({ lane: lane!, settle });

    const first = acceptedEvent({ id: "evt-accept-1", occurredAt: 91_000 });
    await expect(queue.run(first, { attempts: 3 })).resolves.toBe("blocked");
    hold.active = false;
    const second = acceptedEvent({ id: "evt-accept-2", occurredAt: 95_000 });
    await expect(queue.run(second)).resolves.toBe("done");

    expect(names(sent())).toEqual([
      "identify",
      "identify",
      "identify",
      "group",
      "signed_up",
      "identify",
      "signup_accepted",
    ]);
  });

  /** @scenario A second Accept is sent while the first one's job is blocked */
  it("sends each call once for two Accepts at the same moment: one replays, the other skips on its lease", async () => {
    const { acceptedFact, hold, onboard, sent } = await world({ memberships: [membership] });
    await onboard();
    hold.active = false;

    await Promise.all([acceptedFact(), acceptedFact({ screeningId: "s_2" })]);

    // Both under the same message ids would show every track twice: the later one sent nothing.
    expect(names(sent())).toEqual([
      "identify",
      "identify",
      "identify",
      "group",
      "signed_up",
      "identify",
      "signup_accepted",
    ]);
  });
});

describe("given a held sign-up in no organization", () => {
  /** @scenario An accepted sign-up with no organization gets the person and the acceptance only */
  it("sends the person and signup_accepted", async () => {
    const { accept, deliver, sent } = await world();
    await deliver({ type: USER_CREATED_EVENT_TYPE, data: { tenantId: "user-1" } });

    await accept();

    expect(names(sent())).toEqual(["identify", "signup_accepted"]);
  });
});

describe("given signed_up went out before the hold", () => {
  /** @scenario An Accept repeats no milestone already sent */
  it("does not send signed_up again", async () => {
    const { accept, deliver, hold, onboard, sent } = await world({ memberships: [membership] });
    hold.active = false;
    await onboard();
    hold.active = true;
    await deliver({ type: USER_CREATED_EVENT_TYPE, data: { tenantId: "user-1" } });

    await accept();

    expect(names(sent()).filter((name) => name === "signed_up")).toHaveLength(1);
    expect(names(sent()).at(-1)).toBe("signup_accepted");
  });
});

describe("given an accepted sign-up that a later screening holds again", () => {
  /** @scenario A person held again after an Accept is sent what the second hold held back */
  it("sends the join held back the second time on the second Accept", async () => {
    const invited = { ...membership, organizationId: "org-2", organizationName: "Beta" };
    const { accept, deliver, hold, onboard, sent } = await world({
      memberships: [membership, { ...invited, role: "MEMBER" }],
    });
    await onboard();
    await accept();
    const firstAccept = sent().length;

    hold.active = true;
    await deliver({
      type: INVITE_ACCEPTED_EVENT_TYPE,
      data: {
        tenantId: "user-1",
        organizationId: "org-2",
        organizationName: "Beta",
        inviteId: "invite-1",
        role: "MEMBER",
        occurredAt: Date.UTC(2026, 11, 1),
      },
    });
    expect(sent()).toHaveLength(firstAccept);
    await accept({ screeningId: "s_2", occurredAt: Date.UTC(2026, 11, 2) });

    const second = names(sent().slice(firstAccept));
    expect(second.filter((name) => name === "joined_via_invite")).toHaveLength(1);
    expect(second.filter((name) => name === "joined_organization")).toHaveLength(1);
    expect(second.at(-1)).toBe("signup_accepted");
  });
});

describe("given a held sign-up that accepted an invitation", () => {
  /** @scenario A join held back is sent once on Accept */
  it("sends the join and joined_organization once", async () => {
    const { accept, deliver, fetchFn, sent } = await world({
      memberships: [{ ...membership, role: "MEMBER" }],
    });
    await deliver({
      type: INVITE_ACCEPTED_EVENT_TYPE,
      data: {
        tenantId: "user-1",
        organizationId: "org-1",
        organizationName: "Acme",
        inviteId: "invite-1",
        role: "MEMBER",
        occurredAt: Date.UTC(2026, 11, 1),
      },
    });
    expect(fetchFn).not.toHaveBeenCalled();

    await accept({ occurredAt: Date.UTC(2026, 11, 2) });
    await accept({ screeningId: "s_2" });

    expect(names(sent()).filter((name) => name === "joined_via_invite")).toHaveLength(1);
    expect(names(sent()).filter((name) => name === "joined_organization")).toHaveLength(1);
    expect(names(sent()).at(-1)).toBe("signup_accepted");
  });
});

/** Every createdAt the identifies carried, in Unix seconds. */
const createdAtsOf = (calls: Call[]) =>
  calls.flatMap((call) =>
    call.type === "identify" && "createdAt" in call.traits ? [call.traits.createdAt] : [],
  );

describe("given a held sign-up, on Accept", () => {
  /** @scenario An Accept keeps the person's sign-up date */
  it("identifies an onboarded sign-up with the date it signed up, not the Accept's", async () => {
    const { accept, onboard, sent } = await world({ memberships: [membership] });
    await onboard();

    await accept({ occurredAt: Date.UTC(2026, 11, 2) });

    expect(names(sent())).toContain("signed_up");
    expect(new Set(createdAtsOf(sent()))).toEqual(new Set([1]));
  });

  /** @scenario An Accept keeps the person's sign-up date */
  it("identifies a person the SSO domain match added with the date they signed up", async () => {
    const { accept, deliver, sent } = await world({
      memberships: [{ ...membership, role: "MEMBER" }],
    });
    await deliver({
      type: SSO_AUTO_ADDED_EVENT_TYPE,
      data: {
        tenantId: "org-1",
        organizationId: "org-1",
        organizationName: "Acme",
        role: "MEMBER",
        occurredAt: Date.UTC(2026, 11, 1),
      },
    });

    await accept({ occurredAt: Date.UTC(2026, 11, 2) });

    expect(names(sent())).toContain("joined_via_sso");
    expect(new Set(createdAtsOf(sent()))).toEqual(new Set([1]));
  });
});

describe("given a held sign-up whose organization has a project", () => {
  /** @scenario An accepted sign-up has its current usage, plan and email-verified traits */
  it("tells the email as verified, the plan as free and the usage as it stands", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    await repositories.placements.recordProject({
      projectId: "project-1",
      organizationId: "org-1",
    });
    await repositories.organizationsCreated.recordOrganizationCreated({
      organizationId: "org-1",
      createdAt: Date.now(),
    });
    await repositories.milestones.recordOrganization({
      organizationId: "org-1",
      adminUserId: "user-1",
      seeded: false,
    });
    await repositories.members.recordMembershipChange({
      organizationId: "org-1",
      userId: "user-1",
      change: "joined",
      at: 1_000,
    });
    await onboard();

    await accept();

    const traits = sent()
      .slice(0, -1)
      .map((call) => call.traits);
    expect(traits[0]).toMatchObject({ email_verified: true });
    expect(traits).toContainEqual(expect.objectContaining({ plan: "free" }));
    expect(traits).toContainEqual(expect.objectContaining({ project_count: 1 }));
  });
});

describe("given a held sign-up that sent traces while it waited", () => {
  /** @scenario An accepted sign-up's current traits are told before its sign-up is */
  it("sends has_traces and the usage traits after the identify and before signed_up", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    await repositories.placements.recordProject({
      projectId: "project-1",
      organizationId: "org-1",
    });
    await repositories.organizationsCreated.recordOrganizationCreated({
      organizationId: "org-1",
      createdAt: Date.now(),
    });
    await repositories.milestones.recordOrganization({
      organizationId: "org-1",
      adminUserId: "user-1",
      seeded: false,
    });
    await repositories.members.recordMembershipChange({
      organizationId: "org-1",
      userId: "user-1",
      change: "joined",
      at: 1_000,
    });
    await repositories.milestones.recordLastTrace({ organizationId: "org-1", occurredAt: 5_000 });
    await onboard();

    await accept();

    const calls = meaningful(sent());
    const at = (match: (call: Call) => boolean) => calls.findIndex(match);
    const traced = at((call) => call.traits?.has_traces === true);
    const usage = at((call) => call.type === "identify" && "evaluator_count" in call.traits);
    const signedUp = at((call) => call.event === "signed_up");
    expect(calls[traced]?.traits).toMatchObject({ last_trace_at: 5 });
    expect(traced).toBeGreaterThan(0);
    expect(usage).toBeGreaterThan(0);
    expect(Math.max(traced, usage)).toBeLessThan(signedUp);
    expect(at((call) => call.event === "signup_accepted")).toBeGreaterThan(signedUp);
  });
});

describe("given a read for an accepted sign-up fails", () => {
  type World = Awaited<ReturnType<typeof world>>;
  const unavailable = () => Promise.reject(new Error("unavailable"));

  /** @scenario A failed read sends nothing and the acceptance is retried */
  it.each([
    {
      part: "a trait",
      fail: (w: World) =>
        vi.spyOn(w.organizations, "organizationIdsForMember").mockImplementation(unavailable),
    },
    {
      part: "the usage inputs",
      fail: (w: World) =>
        vi.spyOn(w.repositories.projectUsage, "findForProjects").mockImplementation(unavailable),
    },
    {
      part: "the organization's creation time",
      fail: (w: World) =>
        vi
          .spyOn(w.repositories.organizationsCreated, "findOrganizationCreatedAt")
          .mockImplementation(unavailable),
    },
    {
      part: "the memberships",
      fail: (w: World) =>
        vi.spyOn(w.organizations, "findSignUpMemberships").mockImplementation(unavailable),
    },
  ])("sends nothing when $part cannot be read, then everything once", async ({ fail }) => {
    const w = await world({ memberships: [membership] });
    await makePrompt(w.repositories);
    await w.onboard();
    const broken = fail(w);

    await expect(w.accept()).rejects.toThrow("could not read");
    expect(w.sent()).toEqual([]);

    broken.mockRestore();
    await w.accept();

    expect(names(w.sent()).filter((name) => name === "signed_up")).toHaveLength(1);
    expect(names(w.sent()).filter((name) => name === "signup_accepted")).toHaveLength(1);
  });
});

describe.each([
  { missing: "creation copy", recorded: copyAdmin, late: copyCreation },
  { missing: "admin", recorded: copyCreation, late: copyAdmin },
])("given the organization a held person signed up has no $missing", ({ recorded, late }) => {
  /** @scenario "An Accept waits for the usage inputs of an organization the person signed up" */
  it("fails with nothing sent, then sends the usage and signup_accepted once", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    await repositories.placements.recordProject({
      projectId: "project-1",
      organizationId: "org-1",
    });
    await recorded(repositories);
    await onboard();

    await expect(accept()).rejects.toThrow("could not read usage inputs");
    expect(sent()).toEqual([]);
    await late(repositories);
    await accept();

    expect(sent()).toContainEqual(
      expect.objectContaining({ traits: expect.objectContaining({ project_count: 1 }) }),
    );
    expect(names(sent()).filter((name) => name === "signup_accepted")).toHaveLength(1);
  });
});

describe("given the usage inputs of a signed-up organization are never recorded", () => {
  /** @scenario "An Accept gives up on usage inputs that are never recorded" */
  it("sends signup_accepted without the usage on the last attempt, and warns", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    await repositories.placements.recordProject({
      projectId: "project-1",
      organizationId: "org-1",
    });
    await onboard();

    await expect(accept({ deliveryAttempt: 12 })).rejects.toThrow("could not read usage inputs");
    expect(sent()).toEqual([]);
    await accept({ deliveryAttempt: 13 });

    expect(names(sent()).filter((name) => name === "signup_accepted")).toHaveLength(1);
    expect(sent().some((call) => call.traits && "project_count" in call.traits)).toBe(false);
    expect(usageWarn).toHaveBeenCalledExactlyOnceWith(
      {
        organizationId: "org-1",
        userId: "user-1",
        reason: "usage_inputs_not_recorded",
        deliveryAttempt: 13,
      },
      expect.stringContaining("usage is skipped"),
    );
  });
});

describe("given an organization a held person only joined has no usage inputs", () => {
  /** @scenario "An Accept does not wait for usage inputs of an organization the person only joined" */
  it("sends signup_accepted, as such an organization may never have them", async () => {
    const { accept, deliver, repositories, sent } = await world({
      memberships: [{ ...membership, role: "MEMBER" }],
    });
    await repositories.placements.recordProject({
      projectId: "project-1",
      organizationId: "org-1",
    });
    await deliver({
      type: INVITE_ACCEPTED_EVENT_TYPE,
      data: {
        tenantId: "user-1",
        organizationId: "org-1",
        organizationName: "Acme",
        inviteId: "invite-1",
        role: "MEMBER",
      },
    });

    await accept();

    expect(names(sent())).toContain("signup_accepted");
  });
});

/** The last value a person was told for a trait, and where in the sends it was. */
const lastTold = (calls: Call[], trait: string) => {
  const index = calls.findLastIndex((call) => call.traits && trait in call.traits);
  return { index, value: calls[index]?.traits[trait] };
};

function copyCreation(repositories: Repositories) {
  return repositories.organizationsCreated.recordOrganizationCreated({
    organizationId: "org-1",
    createdAt: Date.now(),
  });
}

function copyAdmin(repositories: Repositories) {
  return repositories.milestones.recordOrganization({
    organizationId: "org-1",
    adminUserId: "user-1",
    seeded: false,
  });
}

/** One project of the organization, holding one prompt, with the organization copied. */
async function makePrompt(repositories: Repositories) {
  await copyCreation(repositories);
  await copyAdmin(repositories);
  await repositories.placements.recordProject({
    projectId: "project-1",
    organizationId: "org-1",
  });
  await repositories.projectUsage.forOwner("prompt").store(
    {
      projectId: "project-1",
      promptIds: ["prompt-1"],
      evaluatorIds: [],
      scenarioCount: 0,
      hasScenarioRun: false,
      simulationSetIds: [],
      activeDays: [],
      LastEventOccurredAt: 1_000,
    },
    { aggregateId: "project-1", tenantId: createTenantId("project-1"), key: "project-1" },
  );
}

async function subscribe(repositories: Repositories) {
  await repositories.plans.store(
    {
      held: { outcome: "held", fact: { plan: "GROWTH", occurredAt: 1_000, fromCatchUp: false } },
      winnerEventId: "evt-plan",
      LastEventOccurredAt: 1_000,
    },
    { aggregateId: "org-1", tenantId: createTenantId("org-1") },
  );
}

async function runEvaluationAndSimulation(repositories: Repositories) {
  const organizationId = "org-1";
  await repositories.milestones.recordOrganization({
    organizationId,
    adminUserId: "user-1",
    seeded: false,
  });
  await repositories.milestones.countEvaluation({ organizationId, by: 1 });
  await repositories.milestones.countSimulationRun({ organizationId, by: 1 });
}

describe("given a held sign-up whose organization subscribed while it waited", () => {
  type World = Awaited<ReturnType<typeof world>>;
  const joined = { tenantId: "user-1", organizationId: "org-1", organizationName: "Acme" };

  const arrivals: {
    how: string;
    role: OrganizationUserRole;
    arrive: (w: World) => Promise<unknown>;
  }[] = [
    { how: "onboarded", role: "ADMIN", arrive: (w: World) => w.onboard() },
    {
      how: "accepted an invitation",
      role: "MEMBER",
      arrive: (w: World) =>
        w.deliver({
          type: INVITE_ACCEPTED_EVENT_TYPE,
          data: {
            ...joined,
            inviteId: "invite-1",
            role: "MEMBER",
            occurredAt: Date.UTC(2026, 11, 1),
          },
        }),
    },
    {
      how: "was added by the SSO domain match",
      role: "MEMBER",
      arrive: (w: World) =>
        w.deliver({
          type: SSO_AUTO_ADDED_EVENT_TYPE,
          data: {
            ...joined,
            tenantId: "org-1",
            role: "MEMBER",
            occurredAt: Date.UTC(2026, 11, 1),
          },
        }),
    },
  ];

  /** @scenario An Accept keeps a plan bought while the person waited */
  it.each(arrivals)(
    "tells the paid plan last, never free, for a person who $how",
    async ({ role, arrive }) => {
      const w = await world({ memberships: [{ ...membership, role }] });
      await arrive(w);
      await subscribe(w.repositories);

      await w.accept({ occurredAt: Date.UTC(2026, 11, 2) });

      const told = w
        .sent()
        .filter((call) => call.type === "group" && call.groupId === "org-1")
        .flatMap((call) => (call.traits?.plan === undefined ? [] : [call.traits.plan]));
      expect(told).not.toContain("free");
      expect(told.at(-1)).toBe("growth");
    },
  );
});

describe("given a held sign-up that used the product while it waited", () => {
  /** @scenario An Accept tells what the person did while waiting */
  it.each([
    { trait: "has_prompts", use: makePrompt },
    { trait: "has_subscription", use: subscribe },
    { trait: "has_evaluations", use: runEvaluationAndSimulation },
    { trait: "has_simulations", use: runEvaluationAndSimulation },
  ])("tells $trait as true after signed_up's identify", async ({ trait, use }) => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    await use(repositories);
    await onboard();

    await accept();

    const calls = sent();
    const signedUp = calls.findIndex((call) => call.event === "signed_up");
    const told = lastTold(calls, trait);
    expect(told.value).toBe(true);
    expect(told.index).toBeGreaterThan(signedUp);
  });
});

describe("given an accepted fact as organization records it", () => {
  /** @scenario An accepted held sign-up is identified with how long it waited */
  it("greets a person something was held back from, with no more said on the fact", async () => {
    const { deliver, hold, onboard, sent } = await world({ memberships: [membership] });
    await onboard();
    hold.active = false;

    await deliver({
      type: SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
      data: { screeningId: "s_1", operatorId: "user_ops", occurredAt: 91_000 },
    });

    expect(names(sent())).toContain("signup_accepted");
  });
});

describe("given an accepted account nothing was ever held back from", () => {
  /** @scenario An Accept greets nobody who was not waiting, or who is switched off */
  it("sends neither a replay nor signup_accepted", async () => {
    const { accept, hold, onboard, sent } = await world({ memberships: [membership] });
    hold.active = false;
    await onboard();
    const before = sent().length;

    await accept();

    expect(sent()).toHaveLength(before);
  });
});

describe("given a sign-up that was never held and already made a prompt", () => {
  /** @scenario A sign-up that was not held is told nothing extra */
  it("sends signed_up's identify and no later flags", async () => {
    const { hold, onboard, repositories, sent } = await world({ memberships: [membership] });
    hold.active = false;
    await makePrompt(repositories);

    await onboard();

    const told = sent().filter((call) => call.traits && "has_prompts" in call.traits);
    expect(told.map((call) => call.traits.has_prompts)).toEqual([false]);
  });
});

describe("given the person mark could not be written while the sign-up was held", () => {
  /** @scenario A sign-up marked held back is greeted on Accept even if the person mark failed */
  it("still sends signed_up and signup_accepted on Accept", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    const claim = repositories.claims.claim.bind(repositories.claims);
    let signUpMarked = false;
    const broken = vi.spyOn(repositories.claims, "claim").mockImplementation(async (key, ttl) => {
      if (key.startsWith("nurturing:held_back:signed_up:")) signUpMarked = true;
      if (key === "nurturing:held_back:person:user-1" && !signUpMarked) {
        throw new Error("unavailable");
      }
      return claim(key, ttl);
    });
    await onboard();
    broken.mockRestore();

    await accept();

    expect(names(sent())).toContain("signed_up");
    expect(names(sent()).at(-1)).toBe("signup_accepted");
  });
});

describe("given a held sign-up whose organization started using a coding agent", () => {
  /** @scenario An Accept tells a coding agent used while the person waited */
  it("tells uses_coding_agent and the first session after signed_up", async () => {
    const { accept, onboard, repositories, sent } = await world({ memberships: [membership] });
    await repositories.milestones.recordOrganization({
      organizationId: "org-1",
      adminUserId: "user-1",
      seeded: false,
    });
    await repositories.milestones.recordCodingFirstSession({
      organizationId: "org-1",
      occurredAt: 7_000,
    });
    await repositories.milestones.addCodingAgentType({
      organizationId: "org-1",
      agentType: "claude_code",
    });
    await onboard();

    await accept();

    const calls = sent();
    const signedUp = calls.findIndex((call) => call.event === "signed_up");
    const told = lastTold(calls, "uses_coding_agent");
    expect(told.value).toBe(true);
    expect(told.index).toBeGreaterThan(signedUp);
    expect(calls[told.index]?.traits).toMatchObject({
      coding_first_session_at: 7,
      coding_agent_types: ["claude_code"],
    });
  });
});

describe("given a one-off gateway or governance fact for a held person", () => {
  type World = Awaited<ReturnType<typeof world>>;
  const base = { tenantId: "org-1", occurredAt: 2_000, userId: "user-1", organizationId: "org-1" };

  /** @scenario An Accept tells the one-off facts held back while the person waited */
  it.each([
    {
      trait: "has_app_request",
      on: "identify",
      tell: (w: World) =>
        w.module.deliverPlan({
          key: "kfr-1",
          signal: {
            ...base,
            kind: "key_first_request",
            sourceEventId: "vk-1:first_request",
            virtualKeyId: "vk-1",
          },
        }),
    },
    {
      trait: "has_governance_data",
      on: "group",
      tell: (w: World) =>
        w.module.deliverPlan({
          key: "gsl-1",
          signal: {
            ...base,
            kind: "governance_source_live",
            sourceEventId: "src-1:live",
            sourceId: "src-1",
            sourceType: "otel",
          },
        }),
    },
  ])("sends nothing while held, then $trait on Accept after signed_up", async (fact) => {
    const w = await world({ memberships: [membership] });
    await w.onboard();
    await fact.tell(w);
    expect(w.sent()).toEqual([]);

    await w.accept();

    const calls = w.sent();
    const signedUp = calls.findIndex((call) => call.event === "signed_up");
    const told = lastTold(calls, fact.trait);
    expect(told.value).toBe(true);
    expect(calls[told.index]?.type).toBe(fact.on);
    expect(told.index).toBeGreaterThan(signedUp);
  });
});

describe("given a held sign-up whose organization was given an onboarding variant", () => {
  /** @scenario An Accept tells the organization its onboarding variant */
  it("puts the variant on the organization's group call", async () => {
    const { accept, onboard, sent } = await world({ memberships: [membership], paths: [] });
    await onboard();

    await accept();

    const group = sent().find((call) => call.type === "group" && call.groupId === "org-1");
    expect(group?.traits).toMatchObject({ onboarding_variant: "guided" });
  });
});

describe("given the hold cannot be read", () => {
  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it("sends and marks nothing for a held person", async () => {
    const { onboard, organizations, repositories, sent } = await world({
      memberships: [membership],
    });
    vi.spyOn(organizations, "findHeldSignUps").mockRejectedValue(new Error("unavailable"));

    await expect(onboard()).rejects.toBeInstanceOf(NurturingHoldUnreadError);

    expect(sent()).toEqual([]);
    await expect(
      repositories.claims.exists("nurturing:held_back:signed_up:user-1:org-1"),
    ).resolves.toBe(false);
    await expect(repositories.claims.exists("nurturing:held_back:person:user-1")).resolves.toBe(
      false,
    );
  });

  /** @scenario A failed hold read sends nothing and the delivery is retried */
  it("sends a person who is not held exactly once after a failed read and a good one", async () => {
    const { hold, onboard, organizations, sent } = await world({ memberships: [membership] });
    hold.active = false;
    vi.spyOn(organizations, "findHeldSignUps").mockRejectedValueOnce(new Error("unavailable"));

    await expect(onboard()).rejects.toBeInstanceOf(NurturingHoldUnreadError);
    expect(names(sent())).not.toContain("signed_up");
    await onboard();
    await onboard();

    expect(names(sent()).filter((name) => name === "signed_up")).toHaveLength(1);
  });
});
