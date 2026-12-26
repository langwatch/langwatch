import {
  type BrowserSessionsOverMemory,
  browserSessionsOverMemory,
} from "@langwatch/auth-process/testing";
import type { AuthzApi, AuthzPendingAdmission } from "@langwatch/authz-contract";
import {
  type AdoptionRetirement,
  emptySsoConnection,
  type RetireWaysInAfterAdoptionInput,
  type SsoConnectionState,
  type SsoDomainVerification,
  SsoConnectionNotFoundError,
} from "@langwatch/identity-contract";
/**
 * @vitest-environment node
 * Whether the answer an administrator gave is the answer an arrival gets.
 * Each case asserts the CONSEQUENCE — a membership row, a request, a grant —
 * rather than that a branch was taken.
 * @see specs/identity/join-requests.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type UsersOverMemory, usersOverMemory } from "@langwatch/user-process/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));
vi.mock("@langwatch/observability", () => ({ createLogger: () => log }));

import { SsoConnectionReadRepository } from "../../../sso-connection/repositories/sso-connection.repository.ts";
import { SsoArrivalService } from "../sso-arrival.service.ts";

/** Only the one read an arrival makes; the other two are never reached here. */
class OneConnectionReads extends SsoConnectionReadRepository {
  constructor(readonly getConnection: SsoConnectionReadRepository["getConnection"]) {
    super();
  }

  getDomainOwner(): never {
    throw new Error("an arrival never asks who owns a domain");
  }

  findForOrganization(): never {
    throw new Error("an arrival never lists an organization's connections");
  }
}

const CONNECTION_ID = "local_ssoc_0005NmMMMX8uk3JfupN0JsNdW368m";
const USER = { id: "user_ana", email: "ana@acme.com", name: "Ana" };
const ORG = { id: "org_acme", name: "Acme" };
/** The account row this sign-in wrote: the link that vouched, which the adoption keeps. */
const VOUCHING = { providerId: CONNECTION_ID, accountId: "ana-at-the-idp" };

const DOMAIN_PROOF: SsoDomainVerification = {
  domain: "acme.com",
  method: "dns-txt",
  actorId: null,
  verifiedAtMs: 1_756_000_000_000,
  proofState: "VERIFIED",
  firstAbsentAtMs: null,
  graceEndsAtMs: null,
  tokenHash: "sha256:proof",
};

function connection(over: Partial<SsoConnectionState> = {}): SsoConnectionState {
  return {
    ...emptySsoConnection({ connectionId: CONNECTION_ID }),
    organizationId: ORG.id,
    state: "ACTIVE",
    arrivalPolicy: "request",
    arrivalPolicyDecidedAtMs: 1_756_000_000_000,
    verifiedDomains: ["acme.com"],
    domainVerifications: [DOMAIN_PROOF],
    createdBy: USER.id,
    source: "self-serve",
    ...over,
  };
}

/** user's module holding the arriving person's account, as the sign-in's Better Auth wrote it. */
function usersHoldingTheArrival(): UsersOverMemory {
  const users = usersOverMemory();
  users.signInMethods.signUpWrittenByBetterAuth(USER);
  // The link the sign-in wrote before its hook ran the arrival.
  signsInThroughConnection({ users, userId: USER.id });
  return users;
}

type MembershipWrite = () => Promise<"created" | "already-present">;
type JoinerSeat = "MEMBER" | "DEVELOPER" | "EXTERNAL";

function serviceOver({
  row,
  member = false,
  pendingInvite = null,
  membership = async () => "created",
  joinerSeat = "MEMBER",
  existingSeat,
  pendingAdmission = null,
  held = false,
  users = usersHoldingTheArrival(),
  sessions = browserSessionsOverMemory(),
  retired = async () => ({ retired: 0, complete: true }),
  failingEnding,
  beforeEnding,
}: {
  row: SsoConnectionState | null;
  member?: boolean;
  pendingInvite?: { inviteId: string } | null;
  membership?: MembershipWrite;
  /** The seat the organization hands to joiners (ADR-171). */
  joinerSeat?: JoinerSeat;
  /** The seat a row that was already there holds, when the write collides. */
  existingSeat?: JoinerSeat;
  /** The seat given is held pending: no seat was free (seat-limit-at-provisioning.feature). */
  held?: boolean;
  pendingAdmission?: AuthzPendingAdmission | null;
  /** user's module over memory: whose address an arrival confirms. */
  users?: UsersOverMemory;
  /** auth's real session revocation over memory, reached through identity's bound channel. */
  sessions?: BrowserSessionsOverMemory;
  /** What identity's retirement of the adopted ways in answers, or throws. */
  retired?: () => Promise<AdoptionRetirement>;
  /** Which ending of the sessions, counted from one, fails once. */
  failingEnding?: number;
  /** Holds each ending up between its start and the sessions' deletion. */
  beforeEnding?: () => Promise<void>;
}) {
  let pending = pendingAdmission;
  /** What the arrival did to the organization, in order. */
  const events: string[] = [];
  /** The account's sessions still live at the moment each membership was written. */
  const liveAtMembership: string[][] = [];
  const isMember = vi.fn().mockResolvedValue(member);
  const getMemberSeat = vi.fn(async () => existingSeat ?? joinerSeat);
  const createMembership = vi.fn(async ({ userId }: { userId: string }) => {
    events.push("createMembership");
    liveAtMembership.push(sessions.liveSessionIds({ userId }));
    const outcome = await membership();
    if (outcome === "created") {
      isMember.mockResolvedValue(true);
      // A Developer or a held seat gets no grant, so nothing is pending for them.
      if (joinerSeat !== "DEVELOPER" && !held) {
        pending = { grantId: "rb_admission", occurredAtMs: 1_756_000_000_000, state: "pending" };
      }
    }
    return {
      outcome,
      seat: outcome === "already-present" ? (existingSeat ?? joinerSeat) : joinerSeat,
      pending: held,
    };
  });
  const readPendingAdmission = vi.fn(async () =>
    pending ? { pending: true as const, admission: { ...pending } } : { pending: false as const },
  );
  const completeAdmission = vi.fn(async () => {
    if (!pending) return false;
    pending = null;
    return true;
  });
  const clearPendingAdmission = vi.fn(async () => {
    pending = null;
    return true;
  });
  const attachBindings = vi.fn<AuthzApi["attachBindings"]>(async () => {
    if (pending) pending = { ...pending, state: "applied" as const };
    return { attached: ["rb_admission"], duplicates: [] };
  });

  const getConnection = vi.fn(async ({ connectionId }: { connectionId: string }) => {
    if (!row) throw new SsoConnectionNotFoundError(connectionId);
    return row;
  });
  const requestFromSsoArrival = vi.fn().mockResolvedValue({ raised: true, joinRequestId: "jr_1" });
  const recordSsoArrival = vi.fn<() => Promise<void>>().mockResolvedValue();
  const applyPendingInvite = vi
    .fn()
    .mockResolvedValue(
      pendingInvite
        ? { applied: true, inviteId: pendingInvite.inviteId, role: "MEMBER" }
        : { applied: false },
    );
  const findOrganization = vi.fn().mockResolvedValue(ORG);
  const recordJoined = vi.fn<() => Promise<void>>().mockResolvedValue();
  const joinedAutomatically = vi.fn<() => Promise<void>>().mockResolvedValue();
  const startNurturing = vi.fn();
  const adopt = vi.fn<() => Promise<void>>().mockResolvedValue();
  /** At each retirement: the sessions still live, and how much the arrival had done before. */
  const atRetirement: { live: string[]; eventsBefore: number; confirmed?: boolean }[] = [];
  const retireWaysIn = vi.fn(async ({ userId }: RetireWaysInAfterAdoptionInput) => {
    atRetirement.push({
      live: sessions.liveSessionIds({ userId }),
      eventsBefore: events.length,
      confirmed: (await users.users.findById({ id: userId }))?.emailVerified,
    });
    return retired();
  });

  /** At each verification of the proved address: the sessions still live, and the confirmation. */
  const atVerify: { live: string[]; confirmed?: boolean }[] = [];
  const verifyProvedAddress = vi.fn(async ({ userId }: { userId: string }) => {
    atVerify.push({
      live: sessions.liveSessionIds({ userId }),
      confirmed: (await users.users.findById({ id: userId }))?.emailVerified,
    });
  });
  let endings = 0;
  const endSessions: BrowserSessionsOverMemory["sessions"] = {
    listBrowserSessions: (input) => sessions.sessions.listBrowserSessions(input),
    revokeAllBrowserSessions: async (input) => {
      endings += 1;
      await beforeEnding?.();
      if (endings === failingEnding) throw new Error("the session store blinked");
      return sessions.sessions.revokeAllBrowserSessions(input);
    },
  };

  const connections = new OneConnectionReads(getConnection);
  const authz = createApiFixture<AuthzApi>({
    attachBindings,
    readPendingAdmission,
    completeAdmission,
    clearPendingAdmission,
  });

  return {
    service: SsoArrivalService.create({
      connections,
      authz,
      memberships: {
        isMember,
        getMemberSeat,
        createMembership,
        applyPendingInvite,
        findOrganization,
      },
      joins: { recordJoined },
      joinRequests: { requestFromSsoArrival, recordSsoArrival },
      notifications: { joinedAutomatically, startNurturing },
      adoption: { adopt },
      addresses: users.users,
      waysIn: { retireWaysIn, verifyProvedAddress },
      sessions: endSessions,
    }),
    users,
    sessions,
    events,
    liveAtMembership,
    isMember,
    getMemberSeat,
    getConnection,
    requestFromSsoArrival,
    recordSsoArrival,
    applyPendingInvite,
    attachBindings,
    joinedAutomatically,
    startNurturing,
    recordJoined,
    createMembership,
    readPendingAdmission,
    completeAdmission,
    clearPendingAdmission,
    adopt,
    retireWaysIn,
    atRetirement,
    verifyProvedAddress,
    atVerify,
  };
}

/** An arrival whose provider asserted the address the account holds, as a first sign-in does. */
const arrivalOf = (user: { id: string; email: string; name: string }) => ({
  user,
  assertedEmail: user.email,
  connectionId: CONNECTION_ID,
  account: VOUCHING,
});

const admit = (parts: ReturnType<typeof serviceOver>, domain = "acme.com"): Promise<void> =>
  parts.service.admit({ ...arrivalOf(USER), domain });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("given somebody arriving through a live connection on a domain it proved", () => {
  describe("when the answer is that they ask and an administrator approves", () => {
    /** @scenario "An arrival on a connection that asks keeps the account and waits" */
    it("stands a request to join, and makes them no member", async () => {
      const parts = serviceOver({ row: connection() });

      await admit(parts);

      expect(parts.requestFromSsoArrival).toHaveBeenCalledWith({
        userId: USER.id,
        organizationId: ORG.id,
        domain: "acme.com",
      });
      expect(parts.createMembership).not.toHaveBeenCalled();
    });
  });

  describe("when the answer is that they join automatically", () => {
    /** @scenario "Authenticated user on a proved admitting SSO connection joins its organization" */
    it("makes them a member, with the grant that membership is worth", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

      await admit(parts);

      expect(parts.createMembership).toHaveBeenCalledWith({
        userId: USER.id,
        organizationId: ORG.id,
      });
      // The grant, not just the row: a membership without one is "in the
      // organization" to older code and zero access under RBAC.
      expect(parts.attachBindings).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: ORG.id,
          onDuplicate: "skip",
          bindings: [
            expect.objectContaining({
              principal: { userId: USER.id },
              role: "MEMBER",
              scopeType: "ORGANIZATION",
              scopeId: ORG.id,
            }),
          ],
        }),
      );
      expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
    });
  });

  describe("when single sign-on creates their membership", () => {
    /** @scenario "Single sign-on records the arrival it admitted" */
    it("records the arrival with its connection, once the membership is new", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

      await admit(parts);

      expect(parts.recordSsoArrival).toHaveBeenCalledWith({
        userId: USER.id,
        organizationId: ORG.id,
        domain: "acme.com",
        connectionId: CONNECTION_ID,
      });
    });

    /** @scenario "Single sign-on records the arrival it admitted" */
    it("still finishes the admission when the record cannot be written", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
      parts.recordSsoArrival.mockRejectedValueOnce(new Error("ledger down"));

      await admit(parts);

      expect(parts.attachBindings).toHaveBeenCalled();
      expect(parts.adopt).toHaveBeenCalled();
    });
  });

  describe("when the answer is that nobody new gets in", () => {
    it("leaves them with the account and nothing else", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "refuse" }) });

      await admit(parts);

      expect(parts.createMembership).not.toHaveBeenCalled();
      expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
    });
  });
});

describe("given a connection that must admit nobody new", () => {
  it("admits nobody on a lapsed domain, though the connection is still live", async () => {
    const parts = serviceOver({
      row: connection({ domainVerifications: [{ ...DOMAIN_PROOF, proofState: "LAPSED" }] }),
    });

    await admit(parts);

    expect(parts.createMembership).not.toHaveBeenCalled();
    expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
  });

  it("does not use a legacy compatibility route as authority to admit anyone", async () => {
    const parts = serviceOver({
      row: connection({ source: "legacy-grandfathered", domainVerifications: [] }),
    });

    await admit(parts);

    expect(parts.createMembership).not.toHaveBeenCalled();
    expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
  });

  it("admits nobody while the connection is not on yet", async () => {
    const parts = serviceOver({ row: connection({ state: "VERIFIED" }) });

    await admit(parts);

    expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
  });

  it("admits nobody on a domain it never proved", async () => {
    const parts = serviceOver({ row: connection() });

    await admit(parts, "elsewhere.com");

    expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
  });
});

describe("given an account that is not a connection at all", () => {
  it("does not ask the database about it", async () => {
    const parts = serviceOver({ row: null });

    await parts.service.admit({
      user: USER,
      assertedEmail: USER.email,
      connectionId: "google",
      account: { providerId: "google", accountId: "ana" },
      domain: "acme.com",
    });

    expect(parts.getConnection).not.toHaveBeenCalled();
  });
});

describe("given an arrival this connection was never going to admit", () => {
  const REASON_MESSAGE = "a single sign-on arrival was not considered for admission";

  describe("when the account id is not connection-shaped at all", () => {
    it("logs once at debug with reason not_a_connection_id and admits nobody", async () => {
      const parts = serviceOver({ row: null });

      await parts.service.admit({
        user: USER,
        assertedEmail: USER.email,
        connectionId: "google",
        account: { providerId: "google", accountId: "ana" },
        domain: "acme.com",
      });

      expect(log.info).not.toHaveBeenCalled();
      expect(log.debug).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "not_a_connection_id", connectionId: "google" }),
        REASON_MESSAGE,
      );
      expect(parts.createMembership).not.toHaveBeenCalled();
      expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
    });
  });

  describe("when the connection id looks right but does not resolve", () => {
    it("logs once with reason connection_not_found", async () => {
      const parts = serviceOver({ row: null });

      await admit(parts);

      expect(log.info).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "connection_not_found", connectionId: CONNECTION_ID }),
        REASON_MESSAGE,
      );
      expect(parts.createMembership).not.toHaveBeenCalled();
    });
  });

  describe.each([
    {
      when: "the connection is not live yet",
      reason: "domain_not_live",
      over: { state: "VERIFIED" as const },
      domain: "acme.com",
    },
    {
      when: "the address is on a domain the connection never proved",
      reason: "domain_not_proved",
      over: {},
      domain: "elsewhere.com",
    },
    {
      when: "the domain's published record has lapsed",
      reason: "domain_proof_lapsed",
      over: {
        domainVerifications: [DOMAIN_PROOF, { ...DOMAIN_PROOF, proofState: "LAPSED" as const }],
      },
      domain: "acme.com",
    },
  ])("when $when", ({ reason, over, domain }) => {
    it(`logs once with reason ${reason}`, async () => {
      const parts = serviceOver({ row: connection(over) });

      await admit(parts, domain);

      expect(log.info).toHaveBeenCalledWith(
        expect.objectContaining({ reason, connectionId: CONNECTION_ID, organizationId: ORG.id }),
        REASON_MESSAGE,
      );
      expect(parts.createMembership).not.toHaveBeenCalled();
    });
  });
});

describe("given a domain-matched organization to join", () => {
  it("applies a waiting invitation and writes no default membership", async () => {
    const parts = serviceOver({ row: connection(), pendingInvite: { inviteId: "inv_1" } });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.applyPendingInvite).toHaveBeenCalledWith({
      userId: USER.id,
      organizationId: ORG.id,
      email: USER.email,
    });
    // The invitation's own role and team assignments carry their own grants,
    // so the default MEMBER pair must not run beside them.
    expect(parts.createMembership).not.toHaveBeenCalled();
    expect(parts.attachBindings).not.toHaveBeenCalled();
    expect(parts.joinedAutomatically).not.toHaveBeenCalled();
    expect(parts.startNurturing).toHaveBeenCalledTimes(1);
  });

  it("makes them a MEMBER, grants the organization scope and starts their nurturing", async () => {
    const parts = serviceOver({ row: connection() });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.startNurturing).toHaveBeenCalledTimes(1);

    expect(parts.createMembership).toHaveBeenCalledWith({
      userId: USER.id,
      organizationId: ORG.id,
    });
    expect(parts.attachBindings).toHaveBeenCalledTimes(1);
    expect(parts.startNurturing).toHaveBeenCalledWith({
      userId: USER.id,
      email: USER.email,
      name: USER.name,
      organizationId: ORG.id,
      organizationName: ORG.name,
    });
  });

  it("re-asserts the grant when a concurrent callback already wrote the row", async () => {
    const parts = serviceOver({
      row: connection(),
      membership: async () => "already-present",
      pendingAdmission: {
        grantId: "rb_admission",
        occurredAtMs: 1_756_000_000_000,
        state: "pending",
      },
    });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.attachBindings).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG.id, onDuplicate: "skip" }),
    );
    expect(parts.startNurturing).toHaveBeenCalledOnce();
  });
});

describe("given an organization whose joiner seat is Developer (ADR-171)", () => {
  /** @scenario The joiner seat setting lands SSO joiners as Developers */
  it("tells the admins and starts their nurturing without attaching any grant", async () => {
    const parts = serviceOver({ row: connection(), joinerSeat: "DEVELOPER" });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.attachBindings).not.toHaveBeenCalled();
    expect(parts.joinedAutomatically).toHaveBeenCalledWith({
      organizationId: ORG.id,
      requesterUserId: USER.id,
      domain: "acme.com",
    });
    expect(parts.startNurturing).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A first single sign-on given a Lite Member seat holds the organization-wide Viewer grant" */
  it("grants an arrival given a Lite Member seat the organization-wide Viewer grant", async () => {
    const parts = serviceOver({ row: connection(), joinerSeat: "EXTERNAL" });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.attachBindings).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG.id,
        onDuplicate: "skip",
        bindings: [
          expect.objectContaining({
            principal: { userId: USER.id },
            role: "VIEWER",
            customRoleId: null,
            scopeType: "ORGANIZATION",
            scopeId: ORG.id,
          }),
        ],
      }),
    );
    expect(parts.joinedAutomatically).toHaveBeenCalledTimes(1);
  });

  /** @scenario "An arrival held pending for want of any seat is given no grant" */
  it("attaches no grant and announces nothing for an arrival held pending", async () => {
    const parts = serviceOver({ row: connection(), joinerSeat: "EXTERNAL", held: true });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.attachBindings).not.toHaveBeenCalled();
    expect(parts.joinedAutomatically).not.toHaveBeenCalled();
    expect(parts.startNurturing).not.toHaveBeenCalled();
  });

  it("still resumes a Full member's pending grant when their row was already there", async () => {
    const parts = serviceOver({
      row: connection(),
      joinerSeat: "DEVELOPER",
      existingSeat: "MEMBER",
      membership: async () => "already-present",
      pendingAdmission: {
        grantId: "rb_admission",
        occurredAtMs: 1_756_000_000_000,
        state: "pending",
      },
    });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.attachBindings).toHaveBeenCalledTimes(1);
    expect(parts.joinedAutomatically).toHaveBeenCalledWith(
      expect.objectContaining({ admissionId: "rb_admission" }),
    );
  });

  it("announces nothing when a concurrent callback already created the row", async () => {
    const parts = serviceOver({
      row: connection(),
      joinerSeat: "DEVELOPER",
      membership: async () => "already-present",
    });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.joinedAutomatically).not.toHaveBeenCalled();
    expect(parts.startNurturing).not.toHaveBeenCalled();
    expect(parts.attachBindings).not.toHaveBeenCalled();
  });
});

describe("given the queue will not take the request behind an arrival", () => {
  /** @scenario "A sign-in never fails because the queue would not take the request behind it" */
  it("leaves the sign-in succeeding rather than raising at the person signing in", async () => {
    const parts = serviceOver({ row: connection() });
    parts.requestFromSsoArrival.mockRejectedValue(
      Object.assign(new Error("already waiting"), { code: "join_request_already_pending" }),
    );

    await expect(admit(parts)).resolves.toBeUndefined();
  });

  /** @scenario "An arrival already in the queue is recorded as routine, not as a failure" */
  it("files a duplicate as an ordinary outcome and a surprise as a failure", async () => {
    const routine = serviceOver({ row: connection() });
    routine.requestFromSsoArrival.mockRejectedValue(
      Object.assign(new Error("already waiting"), { code: "join_request_already_pending" }),
    );

    await admit(routine);

    // The adoption's own session ending logs too; the queue's refusal is logged once, as routine.
    const notQueued = log.info.mock.calls.filter(
      ([, message]) => message === "an arrival through a single sign-on connection was not queued",
    );
    expect({ notQueued: notQueued.length, errors: log.error.mock.calls.length }).toEqual({
      notQueued: 1,
      errors: 0,
    });

    log.info.mockClear();
    log.error.mockClear();

    const surprise = serviceOver({ row: connection() });
    surprise.requestFromSsoArrival.mockRejectedValue(new Error("the database went away"));

    await admit(surprise);

    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it("swallows a membership write that fails outright, because the account is committed", async () => {
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      membership: () => Promise.reject(new Error("db down")),
    });

    await expect(admit(parts)).resolves.toBeUndefined();
  });
});

describe("given somebody who already belongs to the organization", () => {
  /** @scenario "Somebody who is already a member is nothing to admit and nothing to ask about" */
  it("asks for nothing and writes nothing", async () => {
    const parts = serviceOver({ row: connection(), member: true });

    await admit(parts);

    expect(parts.requestFromSsoArrival).not.toHaveBeenCalled();
    expect(parts.createMembership).not.toHaveBeenCalled();
  });

  it("leaves an established member's intentionally absent grants alone", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), member: true });

    await admit(parts);

    expect(parts.attachBindings).not.toHaveBeenCalled();
    expect(parts.completeAdmission).not.toHaveBeenCalled();
    // Nothing is pending, so the seat is never read.
    expect(parts.getMemberSeat).not.toHaveBeenCalled();
  });

  /** @scenario "A Lite Member's unfinished admission is resumed with the Viewer grant, never a full one" */
  it("resumes a Lite Member's unfinished admission with the Viewer grant", async () => {
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      member: true,
      existingSeat: "EXTERNAL",
      pendingAdmission: {
        grantId: "rb_admission",
        occurredAtMs: 1_756_000_000_000,
        state: "pending",
      },
    });

    await admit(parts);

    expect(parts.attachBindings).toHaveBeenCalledWith(
      expect.objectContaining({
        bindings: [expect.objectContaining({ principal: { userId: USER.id }, role: "VIEWER" })],
      }),
    );
    expect(parts.completeAdmission).toHaveBeenCalledTimes(1);
  });
});

describe("administrator notices after an automatic admission", () => {
  for (const schedule of ["repeat", "concurrent"] as const) {
    /** @scenario "Repeated or concurrent SSO arrivals announce only the new membership" */
    it(`sends one notice per new membership for ${schedule} callbacks`, async () => {
      const members = new Set<string>();
      const parts = serviceOver({
        row: connection({ arrivalPolicy: "admit" }),
        membership: async () => {
          if (members.has(USER.id)) return "already-present";
          members.add(USER.id);
          return "created";
        },
      });

      if (schedule === "concurrent") {
        await Promise.all([admit(parts), admit(parts)]);
      } else {
        await admit(parts);
        await admit(parts);
      }

      expect([...members]).toEqual([USER.id]);
      expect(parts.joinedAutomatically).toHaveBeenCalledTimes(schedule === "repeat" ? 1 : 2);
      expect(parts.joinedAutomatically).toHaveBeenCalledWith({
        organizationId: ORG.id,
        requesterUserId: USER.id,
        domain: "acme.com",
        admissionId: "rb_admission",
      });
    });
  }

  /** @scenario "A failed automatic SSO notice leaves admission pending for retry" */
  it("leaves the admission pending when the durable notice handoff fails", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    parts.joinedAutomatically.mockRejectedValue(new Error("SMTP unavailable"));

    await expect(admit(parts)).resolves.toBeUndefined();

    expect(parts.createMembership).toHaveBeenCalledOnce();
    expect(parts.attachBindings).toHaveBeenCalledOnce();
    expect(parts.completeAdmission).not.toHaveBeenCalled();
    await expect(parts.readPendingAdmission()).resolves.toMatchObject({
      admission: { state: "applied" },
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER.id, connectionId: CONNECTION_ID }),
      "an arrival through a single sign-on connection was not admitted (the sign-in still succeeded)",
    );
  });

  it("does not announce a second time when the marker was already cleared", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    parts.completeAdmission.mockResolvedValue(false);

    await admit(parts);

    expect(parts.completeAdmission).toHaveBeenCalledOnce();
    expect(parts.joinedAutomatically).toHaveBeenCalledOnce();
  });
});

describe("identity adoption after an authenticated arrival", () => {
  /** @scenario "An admitted SSO user is adopted without a fleet-wide migration pass" */
  it("adopts only the newly admitted person, after the membership is created", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

    await admit(parts);

    expect(parts.adopt).toHaveBeenCalledExactlyOnceWith({ userId: USER.id });
    expect(parts.createMembership.mock.invocationCallOrder[0]).toBeLessThan(
      parts.adopt.mock.invocationCallOrder[0] ?? 0,
    );
  });

  /** @scenario "Existing SSO members retry adoption when new arrivals are refused" */
  it("retries adoption for an existing member when new arrivals are refused", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "refuse" }), member: true });

    await admit(parts);

    expect(parts.adopt).toHaveBeenCalledExactlyOnceWith({ userId: USER.id });
    expect(parts.createMembership).not.toHaveBeenCalled();
    expect(parts.applyPendingInvite).not.toHaveBeenCalled();
  });

  for (const policy of ["refuse", "request"] as const) {
    it(`does not adopt a fresh person while the answer is ${policy}`, async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: policy }) });

      await admit(parts);

      expect(parts.adopt).not.toHaveBeenCalled();
    });
  }
});

describe("an unfinished admission", () => {
  /** @scenario "A later SSO sign-in completes a failed admission grant" */
  it("retries the same grant after a membership survived a failed append", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    parts.attachBindings.mockRejectedValueOnce(new Error("Ledger unavailable"));

    await admit(parts);

    await expect(parts.isMember()).resolves.toBe(true);
    await expect(parts.readPendingAdmission()).resolves.toMatchObject({
      admission: { state: "pending" },
    });
    expect(parts.joinedAutomatically).not.toHaveBeenCalled();

    await admit(parts);

    expect(parts.createMembership).toHaveBeenCalledOnce();
    expect(parts.attachBindings).toHaveBeenCalledTimes(2);
    expect(parts.attachBindings.mock.calls[1]?.[0]).toEqual(
      parts.attachBindings.mock.calls[0]?.[0],
    );
    await expect(parts.readPendingAdmission()).resolves.toEqual({ pending: false });
    expect(parts.joinedAutomatically).toHaveBeenCalledOnce();
  });

  /** @scenario "An SSO admission retry never restores revoked access" */
  it("closes a revoked intent without attaching a replacement grant", async () => {
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      member: true,
      pendingAdmission: {
        grantId: "rb_revoked",
        occurredAtMs: 1_756_000_000_000,
        state: "revoked",
      },
    });

    await admit(parts);

    expect(parts.attachBindings).not.toHaveBeenCalled();
    expect(parts.clearPendingAdmission).toHaveBeenCalledExactlyOnceWith({
      userId: USER.id,
      organizationId: ORG.id,
      grantId: "rb_revoked",
    });
    await expect(parts.readPendingAdmission()).resolves.toEqual({ pending: false });
    expect(parts.joinedAutomatically).not.toHaveBeenCalled();
  });

  /** @scenario "An accepted SSO grant remains pending until projection confirmation" */
  it("neither confirms nor announces a command whose projection has not landed", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    parts.attachBindings.mockResolvedValue({ attached: ["rb_admission"], duplicates: [] });

    await admit(parts);

    await expect(parts.readPendingAdmission()).resolves.toMatchObject({
      admission: { state: "pending" },
    });
    expect(parts.completeAdmission).not.toHaveBeenCalled();
    expect(parts.joinedAutomatically).not.toHaveBeenCalled();
    expect(parts.adopt).not.toHaveBeenCalled();
  });
});

describe("given a process that composed nowhere for a join request to be raised", () => {
  it("admits nobody through a connection that asks, and records that it could not", async () => {
    const getConnection = vi.fn().mockResolvedValue(connection());
    const isMember = vi.fn().mockResolvedValue(false);
    const createMembership = vi.fn();
    const adopt = vi.fn<() => Promise<void>>().mockResolvedValue();
    const service = SsoArrivalService.create({
      connections: new OneConnectionReads(getConnection),
      authz: createApiFixture<AuthzApi>({}),
      memberships: {
        isMember,
        getMemberSeat: vi.fn(),
        createMembership,
        applyPendingInvite: vi.fn(),
        findOrganization: vi.fn(),
      },
      joins: { recordJoined: vi.fn() },
      adoption: { adopt },
      addresses: usersHoldingTheArrival().users,
      waysIn: {
        retireWaysIn: async () => ({ retired: 0, complete: true }),
        verifyProvedAddress: async () => undefined,
      },
      sessions: browserSessionsOverMemory().sessions,
    });

    await service.admit({
      user: USER,
      assertedEmail: USER.email,
      connectionId: CONNECTION_ID,
      account: VOUCHING,
      domain: "acme.com",
    });

    expect(createMembership).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledOnce();
  });
});

/** The account behind the address as user holds it: confirmed, sign-in methods, passkeys. */
async function standingOf({ users: seam, userId }: { users: UsersOverMemory; userId: string }) {
  const { users, signInMethods } = seam;
  const accounts = await users.findSignInAccounts({ email: USER.email });
  return {
    confirmed: (await users.findById({ id: userId }))?.emailVerified,
    methods: accounts.find((account) => account.userId === userId)?.methods,
    passkeys: signInMethods.passkeyCount({ userId }),
  };
}

/** An account on the address with a password and a passkey, as a sign-up through auth leaves it. */
async function accountHoldingPasswordAndPasskey({
  users,
  addressConfirmed,
}: {
  users: UsersOverMemory;
  addressConfirmed: boolean;
}) {
  const { id } = await users.users.registerCredentialAccount({
    name: null,
    email: USER.email,
    password: "a password of their own",
    addressConfirmed,
  });
  users.signInMethods.addPasskey({ userId: id });
  return { ...USER, id };
}

/** Better Auth links the connection's account before the arrival runs. */
function signsInThroughConnection({ users, userId }: { users: UsersOverMemory; userId: string }) {
  users.signInMethods.linkProvider({
    userId,
    provider: VOUCHING.providerId,
    providerAccountId: VOUCHING.accountId,
  });
}

describe("given a person signing in through a connection for the first time", () => {
  describe("when the connection's organization has verified the domain of their address", () => {
    /** @scenario "An SSO sign-in on an organization's verified domain confirms the address" */
    it("confirms the address the account holds, and a second sign-in leaves it confirmed", async () => {
      const users = usersOverMemory();
      const person = {
        ...USER,
        id: (await users.users.create({ name: USER.name, email: USER.email })).id,
      };
      signsInThroughConnection({ users, userId: person.id });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: person,
        assertedEmail: person.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });
      const first = await standingOf({ users, userId: person.id });
      await parts.service.admit({
        user: person,
        assertedEmail: person.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect([first, await standingOf({ users, userId: person.id })]).toEqual([
        { confirmed: true, methods: ["sso"], passkeys: 0 },
        { confirmed: true, methods: ["sso"], passkeys: 0 },
      ]);
    });

    /** @scenario "An SSO arrival whose adoption fails admits nobody" */
    it("admits nobody when the adoption itself fails, and says so", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

      // user refuses an address it cannot parse: the adoption throws, so nobody is admitted.
      await parts.service.admit({
        user: { ...USER, email: "not an address" },
        assertedEmail: "not an address",
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect(parts.events).toEqual([]);
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ userId: USER.id }),
        expect.stringContaining("not admitted"),
      );
    });
    /** @scenario "An SSO arrival for an account that no longer holds the address admits nobody" */
    it("admits nobody when the account holds another address by the time it is adopted", async () => {
      const users = usersOverMemory();
      const { id } = await users.users.create({ name: USER.name, email: USER.email });
      signsInThroughConnection({ users, userId: id });
      await users.users.updateEmail({ id, email: "ana@elsewhere.test" });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: { ...USER, id },
        assertedEmail: USER.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect({
        events: parts.events,
        confirmed: (await users.users.findById({ id }))?.emailVerified,
      }).toEqual({ events: [], confirmed: false });
    });
  });

  describe("when the address is on a domain the organization has not verified", () => {
    /** @scenario "An SSO sign-in for an address outside the organization's verified domains leaves it unconfirmed" */
    it("leaves the address unconfirmed", async () => {
      const users = usersOverMemory();
      const elsewhere = "ana@elsewhere.test";
      const { id } = await users.users.create({ name: USER.name, email: elsewhere });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: { ...USER, id, email: elsewhere },
        assertedEmail: elsewhere,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "elsewhere.test",
      });

      expect((await users.users.findById({ id }))?.emailVerified).toBe(false);
    });
  });

  describe("when the domain's proof has lapsed", () => {
    it("leaves the address unconfirmed", async () => {
      const users = usersOverMemory();
      const person = {
        ...USER,
        id: (await users.users.create({ name: USER.name, email: USER.email })).id,
      };
      const lapsed = { ...DOMAIN_PROOF, proofState: "LAPSED" as const, firstAbsentAtMs: 1 };
      const parts = serviceOver({ row: connection({ domainVerifications: [lapsed] }), users });

      await parts.service.admit({
        user: person,
        assertedEmail: person.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect((await users.users.findById({ id: person.id }))?.emailVerified).toBe(false);
    });
  });
});

describe("given an unconfirmed account somebody made on the address with a password and a passkey", () => {
  describe("when the owner of the address signs in through the connection on its verified domain", () => {
    /** @scenario "An SSO sign-in that confirms an address removes the password and passkeys set before it" */
    it("confirms the address and keeps only the single sign-on link", async () => {
      const users = usersOverMemory();
      const account = await accountHoldingPasswordAndPasskey({ users, addressConfirmed: false });
      signsInThroughConnection({ users, userId: account.id });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: account,
        assertedEmail: account.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect(await standingOf({ users, userId: account.id })).toEqual({
        confirmed: true,
        methods: ["sso"],
        passkeys: 0,
      });
    });
  });
});

describe("given a confirmed account holding a password and a passkey", () => {
  describe("when its owner signs in through the connection on its verified domain", () => {
    /** @scenario "An SSO sign-in leaves a confirmed account's sign-in methods as they were" */
    it("keeps the password, the passkey and the single sign-on link", async () => {
      const users = usersOverMemory();
      const account = await accountHoldingPasswordAndPasskey({ users, addressConfirmed: true });
      signsInThroughConnection({ users, userId: account.id });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: account,
        assertedEmail: account.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect(await standingOf({ users, userId: account.id })).toEqual({
        confirmed: true,
        methods: ["password", "sso"],
        passkeys: 1,
      });
    });
  });
});

/** The stranger's account on the owner's address, which the owner's sign-in has just linked. */
async function strangersAccountLinked() {
  const users = usersOverMemory();
  const account = await accountHoldingPasswordAndPasskey({ users, addressConfirmed: false });
  signsInThroughConnection({ users, userId: account.id });
  return { users, account };
}

describe("given an unconfirmed account somebody made on the address and stayed signed in to", () => {
  describe("when the owner of the address signs in through the connection on its verified domain", () => {
    /** @scenario "An SSO sign-in that adopts an account ends its sessions before the organization admits it" */
    it("ends every session on the account before the organization admits it", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });
      parts.sessions.seedLiveSession({ userId: account.id });

      await parts.service.admit({
        user: account,
        assertedEmail: account.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect({
        events: parts.events,
        liveAtMembership: parts.liveAtMembership,
        liveAfter: parts.sessions.liveSessionIds({ userId: account.id }),
      }).toEqual({ events: ["createMembership"], liveAtMembership: [[]], liveAfter: [] });
    });
  });

  describe("when the sign-in's own session was committed before the arrival", () => {
    /** @scenario "An SSO arrival that adopts an account keeps the session its own sign-in minted" */
    it("ends the stranger's session and keeps the one this sign-in minted", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });
      parts.sessions.seedLiveSession({ userId: account.id });
      const minted = parts.sessions.seedLiveSession({ userId: account.id });

      await parts.service.admit({
        ...arrivalOf(account),
        domain: "acme.com",
        mintedSessionId: minted,
      });

      expect({
        liveAtMembership: parts.liveAtMembership,
        liveAfter: parts.sessions.liveSessionIds({ userId: account.id }),
      }).toEqual({ liveAtMembership: [[minted]], liveAfter: [minted] });
    });
  });

  describe("when ending the account's sessions fails", () => {
    /** @scenario "An SSO arrival whose session ending fails removes nothing and admits nobody" */
    it("admits nobody and removes nothing, so the stranger's session and ways in wait for the next arrival", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });
      const strangersSession = parts.sessions.seedLiveSession({ userId: account.id });
      parts.sessions.setStoreDown(true);

      await parts.service.admit({
        user: account,
        assertedEmail: account.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      parts.sessions.setStoreDown(false);
      expect({
        events: parts.events,
        standing: await standingOf({ users, userId: account.id }),
        live: parts.sessions.liveSessionIds({ userId: account.id }),
      }).toEqual({
        events: [],
        standing: { confirmed: false, methods: ["password", "sso"], passkeys: 1 },
        live: [strangersSession],
      });
    });

    /** @scenario "An SSO arrival whose session ending fails removes nothing and admits nobody" */
    it("lets the next arrival end the sessions, adopt the account and only then admit it", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });
      parts.sessions.seedLiveSession({ userId: account.id });
      const arrive = () =>
        parts.service.admit({
          user: account,
          assertedEmail: account.email,
          connectionId: CONNECTION_ID,
          account: VOUCHING,
          domain: "acme.com",
        });
      parts.sessions.setStoreDown(true);
      await arrive();
      parts.sessions.setStoreDown(false);

      await arrive();

      expect({
        events: parts.events,
        liveAtMembership: parts.liveAtMembership,
        standing: await standingOf({ users, userId: account.id }),
      }).toEqual({
        events: ["createMembership"],
        liveAtMembership: [[]],
        standing: { confirmed: true, methods: ["sso"], passkeys: 0 },
      });
    });
  });

  describe("when the account also holds a social link and another subject on the connection", () => {
    it("keeps only the link this sign-in wrote, matched by provider and account id", async () => {
      const users = usersOverMemory();
      const account = await accountHoldingPasswordAndPasskey({ users, addressConfirmed: false });
      users.signInMethods.linkProvider({ userId: account.id, provider: "github" });
      users.signInMethods.linkProvider({
        userId: account.id,
        provider: CONNECTION_ID,
        providerAccountId: "a-stranger-at-the-idp",
      });
      signsInThroughConnection({ users, userId: account.id });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: account,
        assertedEmail: account.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      const links = await users.users.listLinkedAccounts({ userId: account.id });
      expect(links.map((link) => `${link.provider}:${link.providerAccountId}`)).toEqual([
        `${VOUCHING.providerId}:${VOUCHING.accountId}`,
      ]);
    });

    it("keeps the link by the provider it was written under while the connection is being migrated", async () => {
      const users = usersOverMemory();
      const account = await accountHoldingPasswordAndPasskey({ users, addressConfirmed: false });
      const written = users.signInMethods.linkProvider({
        userId: account.id,
        provider: "local_ssoc_the_connection_it_replaces",
        providerAccountId: VOUCHING.accountId,
      });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        user: account,
        assertedEmail: account.email,
        connectionId: CONNECTION_ID,
        account: { providerId: written.provider, accountId: written.providerAccountId },
        domain: "acme.com",
      });

      const links = await users.users.listLinkedAccounts({ userId: account.id });
      expect(links.map((link) => link.provider)).toEqual([written.provider]);
    });
  });
});

describe("given a newcomer whose account this sign-in created", () => {
  describe("when the arrival confirms the address", () => {
    /** @scenario "An SSO sign-in that adopts an account ends its sessions before the organization admits it" */
    it("ends any session the account held, before the library creates this sign-in's own", async () => {
      const users = usersOverMemory();
      const person = {
        ...USER,
        id: (await users.users.create({ name: USER.name, email: USER.email })).id,
      };
      signsInThroughConnection({ users, userId: person.id });
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });
      // The library creates the sign-in's session after the link hook that runs the arrival.
      parts.sessions.seedLiveSession({ userId: person.id });

      await parts.service.admit({
        user: person,
        assertedEmail: person.email,
        connectionId: CONNECTION_ID,
        account: VOUCHING,
        domain: "acme.com",
      });

      expect({
        events: parts.events,
        live: parts.sessions.liveSessionIds({ userId: person.id }),
        confirmed: (await users.users.findById({ id: person.id }))?.emailVerified,
      }).toEqual({ events: ["createMembership"], live: [], confirmed: true });
    });
  });
});

describe("given an unconfirmed account identity has taken on, which a stranger made and stayed signed in to", () => {
  const arriveAs = (parts: ReturnType<typeof serviceOver>, user: typeof USER) =>
    parts.service.admit({ ...arrivalOf(user), domain: "acme.com" });

  describe("when the owner of the address signs in through the connection on its verified domain", () => {
    /** @scenario "An SSO arrival that adopts an account identity has taken on retires its ways in before admitting it" */
    /** @scenario "The proved address is verified only as the adoption's last step" */
    it("asks identity to retire every way in but this sign-in's link, verifies last, confirms and admits", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await arriveAs(parts, account);

      expect({
        asked: parts.retireWaysIn.mock.calls[0]?.[0],
        atRetirement: parts.atRetirement.map((at) => ({
          eventsBefore: at.eventsBefore,
          confirmed: at.confirmed,
        })),
        verified: parts.verifyProvedAddress.mock.calls,
        // identity verifies after the second ending, before user confirms.
        atVerify: parts.atVerify,
        events: parts.events,
        confirmed: (await users.users.findById({ id: account.id }))?.emailVerified,
      }).toEqual({
        asked: {
          userId: account.id,
          keep: {
            kind: "link",
            providerId: VOUCHING.providerId,
            providerAccountId: VOUCHING.accountId,
          },
          removedAccountIds: [expect.any(String)],
        },
        atRetirement: [{ eventsBefore: 0, confirmed: false }],
        verified: [[{ userId: account.id, provedAddress: account.email }]],
        atVerify: [{ live: [], confirmed: false }],
        events: ["createMembership"],
        confirmed: true,
      });
    });
  });

  describe("when the second ending of the sessions fails and the owner signs in again", () => {
    /** @scenario "A proof whose second session ending fails ends the sessions on its retry" */
    it("ends the sessions on the retry, though it drops nothing more, before confirming", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({
        row: connection({ arrivalPolicy: "admit" }),
        users,
        failingEnding: 2,
      });
      await arriveAs(parts, account);
      const afterFirst = (await users.users.findById({ id: account.id }))?.emailVerified;
      // A session a way identity still served opened between the two arrivals.
      parts.sessions.seedLiveSession({ userId: account.id });

      await arriveAs(parts, account);

      expect({
        afterFirst,
        liveAtMembership: parts.liveAtMembership,
        confirmed: (await users.users.findById({ id: account.id }))?.emailVerified,
      }).toEqual({ afterFirst: false, liveAtMembership: [[]], confirmed: true });
    });
  });

  describe("when the connection proved the domain but is not live yet", () => {
    /** @scenario "An SSO link whose retirement was unfinished is finished by its arrival on a connection not live yet" */
    it("finishes the adoption and confirms the address, but admits nobody", async () => {
      const { users, account } = await strangersAccountLinked();
      const parts = serviceOver({
        row: connection({ state: "VERIFIED", arrivalPolicy: "admit" }),
        users,
      });

      await arriveAs(parts, account);

      expect({
        retirements: parts.retireWaysIn.mock.calls.length,
        events: parts.events,
        standing: await standingOf({ users, userId: account.id }),
      }).toEqual({
        retirements: 1,
        events: [],
        standing: { confirmed: true, methods: ["sso"], passkeys: 0 },
      });
    });
  });

  describe("when a competing arrival through another link of the account adopted it first", () => {
    /** @scenario "A competing arrival whose vouching link another adoption removed deletes nothing" */
    it("admits nobody through the removed link, leaves it unconfirmed and keeps the first arrival's link", async () => {
      const { users, account } = await strangersAccountLinked();
      const other = users.signInMethods.linkProvider({
        userId: account.id,
        provider: CONNECTION_ID,
        providerAccountId: "someone-else-at-the-idp",
      });
      // The first arrival's retirement is unfinished, so the account is still unconfirmed.
      const parts = serviceOver({
        row: connection({ arrivalPolicy: "admit" }),
        users,
        retired: async () => ({ retired: 1, complete: false }),
      });

      await arriveAs(parts, account);
      await parts.service.admit({
        ...arrivalOf(account),
        account: { providerId: other.provider, accountId: other.providerAccountId },
        domain: "acme.com",
      });

      const links = await users.users.listLinkedAccounts({ userId: account.id });
      expect({
        events: parts.events,
        adopted: parts.adopt.mock.calls.length,
        confirmed: (await users.users.findById({ id: account.id }))?.emailVerified,
        links: links.map((link) => `${link.provider}:${link.providerAccountId}`),
        retirements: parts.retireWaysIn.mock.calls.length,
      }).toEqual({
        events: [],
        adopted: 0,
        confirmed: false,
        links: [`${VOUCHING.providerId}:${VOUCHING.accountId}`],
        retirements: 1,
      });
    });
  });

  describe("when identity cannot retire the ways in the adoption removed", () => {
    /** @scenario "An SSO arrival that adopts an account identity has taken on retires its ways in before admitting it" */
    /** @scenario "A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them" */
    it("admits nobody and leaves the address unconfirmed, whether identity throws or answers unfinished", async () => {
      const outcomes = [];
      for (const retired of [
        async (): Promise<AdoptionRetirement> => {
          throw new Error("identity's store is unavailable");
        },
        async () => ({ retired: 0, complete: false }),
      ]) {
        const { users, account } = await strangersAccountLinked();
        const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users, retired });
        await arriveAs(parts, account);
        outcomes.push({
          events: parts.events,
          confirmed: (await users.users.findById({ id: account.id }))?.emailVerified,
        });
      }

      expect(outcomes).toEqual([
        { events: [], confirmed: false },
        { events: [], confirmed: false },
      ]);
    });

    /** @scenario "A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them" */
    it("lets the next arrival adopt it again, ask identity again and only then confirm and admit it", async () => {
      const { users, account } = await strangersAccountLinked();
      let calls = 0;
      const parts = serviceOver({
        row: connection({ arrivalPolicy: "admit" }),
        users,
        retired: async () => {
          calls += 1;
          if (calls === 1) throw new Error("the retirement stopped part way");
          return { retired: 1, complete: true };
        },
      });
      await arriveAs(parts, account);
      const afterFirst = (await users.users.findById({ id: account.id }))?.emailVerified;
      // Identity's fold re-created the row of the password it still served.
      users.signInMethods.linkProvider({ userId: account.id, provider: "credential" });
      parts.sessions.seedLiveSession({ userId: account.id });

      await arriveAs(parts, account);

      expect({
        afterFirst,
        removedOnRetry: parts.retireWaysIn.mock.calls[1]?.[0].removedAccountIds?.length,
        liveAtRetirement: parts.atRetirement.map((at) => at.live),
        liveAfter: parts.sessions.liveSessionIds({ userId: account.id }),
        liveAtMembership: parts.liveAtMembership,
        events: parts.events,
        standing: await standingOf({ users, userId: account.id }),
      }).toEqual({
        afterFirst: false,
        removedOnRetry: 1,
        liveAtRetirement: [[], []],
        liveAfter: [],
        liveAtMembership: [[]],
        events: ["createMembership"],
        standing: { confirmed: true, methods: ["sso"], passkeys: 0 },
      });
    });
  });
});

describe("given a person who changed their address to another on the connection's verified domain", () => {
  /** A person signed up through the link for one address, then moved the account to another. */
  async function movedAccount() {
    const users = usersOverMemory();
    const account = await accountHoldingPasswordAndPasskey({ users, addressConfirmed: true });
    signsInThroughConnection({ users, userId: account.id });
    await users.users.updateEmail({ id: account.id, email: "bea@acme.com" });
    return { users, account: { ...account, email: "bea@acme.com" } };
  }

  describe("when they sign in again through the link and the provider asserts the first address", () => {
    /** @scenario "An SSO sign-in confirms only the address its provider asserted in that sign-in" */
    it("admits them as before, but confirms nothing and removes no sign-in method", async () => {
      const { users, account } = await movedAccount();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        ...arrivalOf(account),
        assertedEmail: USER.email,
        domain: "acme.com",
      });

      const row = await users.users.findById({ id: account.id });
      const links = await users.users.listLinkedAccounts({ userId: account.id });
      expect({
        events: parts.events,
        confirmed: row?.emailVerified,
        links: links.map((link) => link.provider).toSorted(),
        passkeys: users.signInMethods.passkeyCount({ userId: account.id }),
        retirements: parts.retireWaysIn.mock.calls.length,
      }).toEqual({
        events: ["createMembership"],
        confirmed: false,
        links: ["credential", VOUCHING.providerId].toSorted(),
        passkeys: 1,
        retirements: 0,
      });
    });

    /** @scenario "An SSO sign-in confirms only the address its provider asserted in that sign-in" */
    it("confirms nothing when the sign-in carried no assertion at all", async () => {
      const { users, account } = await movedAccount();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({ ...arrivalOf(account), assertedEmail: null, domain: "acme.com" });

      expect((await users.users.findById({ id: account.id }))?.emailVerified).toBe(false);
    });
  });

  describe("when the provider asserts the account's own address, in another case", () => {
    /** @scenario "An SSO sign-in confirms only the address its provider asserted in that sign-in" */
    it("confirms it", async () => {
      const { users, account } = await movedAccount();
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), users });

      await parts.service.admit({
        ...arrivalOf(account),
        assertedEmail: " Bea@ACME.com ",
        domain: "acme.com",
      });

      expect((await users.users.findById({ id: account.id }))?.emailVerified).toBe(true);
    });
  });
});

describe("given an arrival whose collaborators stop answering", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Whether the sign-in is let through by the time its limit has passed. */
  async function signsInWithinTheLimit(arrival: Promise<void>): Promise<boolean> {
    let done = false;
    void arrival.then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(7_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    return done;
  }

  /** @scenario "A single sign-on arrival has one time limit, and the person still gets in" */
  it("lets them in at the limit, and the next sign-in finishes the admission", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    parts.attachBindings.mockReturnValueOnce(new Promise(() => {}));

    expect(await signsInWithinTheLimit(admit(parts))).toBe(true);
    expect(log.error).toHaveBeenCalledOnce();
    expect(parts.adopt).not.toHaveBeenCalled();

    await admit(parts);
    expect(parts.attachBindings).toHaveBeenCalledTimes(2);
    expect(parts.completeAdmission).toHaveBeenCalledOnce();
    expect(parts.adopt).toHaveBeenCalledExactlyOnceWith({ userId: USER.id });
  });

  /** @scenario "A single sign-on arrival has one time limit, and the person still gets in" */
  it("counts slow steps together, not one by one", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    const slow = () => new Promise<void>((resolve) => setTimeout(resolve, 5_000));
    parts.joinedAutomatically.mockImplementation(slow);
    parts.adopt.mockImplementation(slow);

    expect(await signsInWithinTheLimit(admit(parts))).toBe(true);
  });

  /** @scenario "An arrival past its time limit does not end the session the sign-in just created" */
  it("ends no session once the sign-in went on, and the next sign-in confirms the address", async () => {
    let answer: (value: AdoptionRetirement) => void = () => {};
    const retired = vi
      .fn<() => Promise<AdoptionRetirement>>()
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ retired: 0, complete: true });
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), retired });

    expect(await signsInWithinTheLimit(admit(parts))).toBe(true);
    const session = parts.sessions.seedLiveSession({ userId: USER.id });
    answer({ retired: 0, complete: true });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(parts.sessions.liveSessionIds({ userId: USER.id })).toHaveLength(1);
    expect(parts.createMembership).not.toHaveBeenCalled();
    expect((await parts.users.users.findById({ id: USER.id }))?.emailVerified).toBe(false);

    await parts.service.admit({
      ...arrivalOf(USER),
      domain: "acme.com",
      mintedSessionId: session,
    });
    expect(parts.createMembership).toHaveBeenCalledOnce();
    expect((await parts.users.users.findById({ id: USER.id }))?.emailVerified).toBe(true);
  });
});

describe("given an arrival that goes on after its sign-in stopped waiting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A promise the test settles, so a step answers only after the limit. */
  function held<T>() {
    let answer: (value: T) => void = () => {};
    const promise = new Promise<T>((resolve) => (answer = resolve));
    return { promise, answer };
  }

  const signIn = (parts: ReturnType<typeof serviceOver>, mintedSessionId?: string) =>
    parts.service.admit({ ...arrivalOf(USER), domain: "acme.com", mintedSessionId });

  const isConfirmed = async (parts: ReturnType<typeof serviceOver>) =>
    (await parts.users.users.findById({ id: USER.id }))?.emailVerified;

  /** @scenario "A late arrival that knows its own session finishes the sign-in" */
  it("ends the earlier session, keeps its own, and confirms and admits the person", async () => {
    const retirement = held<AdoptionRetirement>();
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      retired: () => retirement.promise,
    });
    parts.sessions.seedLiveSession({ userId: USER.id });
    const own = parts.sessions.seedLiveSession({ userId: USER.id });

    const signedIn = signIn(parts, own);
    await vi.advanceTimersByTimeAsync(8_000);
    await signedIn;
    expect(parts.createMembership).not.toHaveBeenCalled();
    retirement.answer({ retired: 0, complete: true });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(parts.sessions.liveSessionIds({ userId: USER.id })).toEqual([own]);
    expect(await isConfirmed(parts)).toBe(true);
    expect(parts.createMembership).toHaveBeenCalledOnce();
  });

  /** @scenario "A late arrival does not end the session of a newer sign-in" */
  it("ends no session once a newer sign-in ended its own", async () => {
    const first = held<AdoptionRetirement>();
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      retired: vi
        .fn<() => Promise<AdoptionRetirement>>()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue({ retired: 0, complete: true }),
    });
    const older = signIn(parts, parts.sessions.seedLiveSession({ userId: USER.id }));
    await vi.advanceTimersByTimeAsync(8_000);
    await older;

    const newer = parts.sessions.seedLiveSession({ userId: USER.id });
    await signIn(parts, newer);
    first.answer({ retired: 0, complete: true });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(parts.sessions.liveSessionIds({ userId: USER.id })).toEqual([newer]);
    expect(await isConfirmed(parts)).toBe(true);
    expect(parts.createMembership).toHaveBeenCalledOnce();
  });

  /** @scenario "The limit passing while the sessions are being ended spares the sign-in's own" */
  it("keeps the session made after the ending began, and ends the earlier one", async () => {
    const ending = held<void>();
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      beforeEnding: () => ending.promise,
    });
    parts.sessions.seedLiveSession({ userId: USER.id });

    const signedIn = signIn(parts);
    await vi.advanceTimersByTimeAsync(8_000);
    await signedIn;
    const own = parts.sessions.seedLiveSession({ userId: USER.id });
    ending.answer();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(parts.sessions.liveSessionIds({ userId: USER.id })).toEqual([own]);
    expect(await isConfirmed(parts)).toBe(true);
  });
});

describe("the join fact the person's sign-up card is drawn from (ADR-228, ADR-179)", () => {
  // Ids only: the address stays out of the event log, organization reads it itself.
  const SSO_JOIN = { userId: USER.id, organizationId: ORG.id };

  /** @scenario "A join through SSO is a line on the person's card" */
  it("records a new automatic join as one fact", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

    await admit(parts);

    expect(parts.recordJoined).toHaveBeenCalledExactlyOnceWith(SSO_JOIN);
  });

  /** @scenario "A join through SSO is a line on the person's card" */
  it("finishes the sign-in within a bounded time when the join fact never answers", async () => {
    vi.useFakeTimers();
    try {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
      parts.recordJoined.mockReturnValue(new Promise<void>(() => {}));

      let done = false;
      void admit(parts).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(5_000);

      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("records a join through a waiting invitation as one fact", async () => {
    const parts = serviceOver({
      row: connection({ arrivalPolicy: "admit" }),
      pendingInvite: { inviteId: "inv_1" },
    });

    await admit(parts);

    expect(parts.recordJoined).toHaveBeenCalledExactlyOnceWith(SSO_JOIN);
  });

  /** @scenario "A join through SSO is a line on the person's card" */
  it("records nothing for a sign-in that already had the membership", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }), member: true });

    await admit(parts);

    expect(parts.recordJoined).not.toHaveBeenCalled();
  });

  it("still admits them when the fact cannot be recorded, and says so at error", async () => {
    const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
    parts.recordJoined.mockRejectedValueOnce(new Error("command queue down"));

    await admit(parts);

    expect(parts.attachBindings).toHaveBeenCalledTimes(1);
    expect(parts.adopt).toHaveBeenCalledWith({ userId: USER.id });
    expect(log.error).toHaveBeenCalledOnce();
  });
});
