import type { AuthzApi, AuthzPendingAdmission } from "@langwatch/authz-contract";
import {
  emptySsoConnection,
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
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));
vi.mock("@langwatch/observability", () => ({ createLogger: () => log }));

import { SsoConnectionReadRepository } from "../../../sso-connection/repositories/sso-connection.repository.ts";
import type { SsoArrivalSignupAnnouncement } from "../../rules/sso-arrival-contract.rules.ts";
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
}) {
  let pending = pendingAdmission;
  const isMember = vi.fn().mockResolvedValue(member);
  const getMemberSeat = vi.fn(async () => existingSeat ?? joinerSeat);
  const createMembership = vi.fn(async () => {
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
  const joinedAutomatically = vi.fn<() => Promise<void>>().mockResolvedValue();
  const announceSignup = vi.fn<SsoArrivalSignupAnnouncement["announceJoin"]>().mockResolvedValue();
  const startNurturing = vi.fn();
  const adopt = vi.fn<() => Promise<void>>().mockResolvedValue();

  // user's confirmation over one account row: only the address the account holds is confirmed.
  const account = { id: USER.id, email: USER.email, emailVerified: false };
  const markEmailConfirmed = vi.fn<UserApi["markEmailConfirmed"]>(async ({ userId, email }) => {
    if (userId !== account.id || email !== account.email) return "not_held";
    if (account.emailVerified) return "already_confirmed";
    account.emailVerified = true;
    return "confirmed";
  });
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
      joinRequests: { requestFromSsoArrival, recordSsoArrival },
      notifications: { joinedAutomatically, startNurturing },
      signups: { announceJoin: announceSignup },
      adoption: { adopt },
      addresses: createApiFixture<Pick<UserApi, "markEmailConfirmed">>({ markEmailConfirmed }),
    }),
    account,
    markEmailConfirmed,
    isMember,
    getMemberSeat,
    getConnection,
    requestFromSsoArrival,
    recordSsoArrival,
    applyPendingInvite,
    attachBindings,
    joinedAutomatically,
    announceSignup,
    startNurturing,
    createMembership,
    readPendingAdmission,
    completeAdmission,
    clearPendingAdmission,
    adopt,
  };
}

const admit = (parts: ReturnType<typeof serviceOver>, domain = "acme.com"): Promise<void> =>
  parts.service.admit({ user: USER, connectionId: CONNECTION_ID, domain });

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

    await parts.service.admit({ user: USER, connectionId: "google", domain: "acme.com" });

    expect(parts.getConnection).not.toHaveBeenCalled();
  });
});

describe("given an arrival this connection was never going to admit", () => {
  const REASON_MESSAGE = "a single sign-on arrival was not considered for admission";

  describe("when the account id is not connection-shaped at all", () => {
    it("logs once at debug with reason not_a_connection_id and admits nobody", async () => {
      const parts = serviceOver({ row: null });

      await parts.service.admit({ user: USER, connectionId: "google", domain: "acme.com" });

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
    expect(parts.announceSignup).toHaveBeenCalledWith({
      userId: USER.id,
      userName: USER.name,
      userEmail: USER.email,
      organizationId: ORG.id,
      organizationName: ORG.name,
    });
  });

  /** @scenario "Joining through a domain or an SSO connection is announced too" */
  it("makes them a MEMBER, grants the organization scope and announces it", async () => {
    const parts = serviceOver({ row: connection() });

    await parts.service.joinOrganization({
      user: USER,
      org: ORG,
      domain: "acme.com",
      connectionId: CONNECTION_ID,
    });

    expect(parts.announceSignup).toHaveBeenCalledWith({
      userId: USER.id,
      userName: USER.name,
      userEmail: USER.email,
      organizationId: ORG.id,
      organizationName: ORG.name,
    });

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

  it("still admits them when the sign-up announcement cannot be posted", async () => {
    const parts = serviceOver({ row: connection() });
    parts.announceSignup.mockRejectedValue(new Error("slack down"));

    await expect(
      parts.service.joinOrganization({
        user: USER,
        org: ORG,
        domain: "acme.com",
        connectionId: CONNECTION_ID,
      }),
    ).resolves.toBeUndefined();
    expect(parts.createMembership).toHaveBeenCalledTimes(1);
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
    expect(parts.announceSignup).toHaveBeenCalledOnce();
  });
});

describe("given an organization whose joiner seat is Developer (ADR-171)", () => {
  /** @scenario The joiner seat setting lands SSO joiners as Developers */
  it("tells the admins and announces the signup without attaching any grant", async () => {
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
    expect(parts.announceSignup).toHaveBeenCalledWith({
      userId: USER.id,
      userName: USER.name,
      userEmail: USER.email,
      organizationId: ORG.id,
      organizationName: ORG.name,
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
    expect(parts.announceSignup).not.toHaveBeenCalled();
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
    expect(parts.announceSignup).not.toHaveBeenCalled();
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

    expect(log.info).toHaveBeenCalledTimes(1);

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
      adoption: { adopt },
      addresses: createApiFixture<Pick<UserApi, "markEmailConfirmed">>({
        markEmailConfirmed: async () => "confirmed",
      }),
    });

    await service.admit({ user: USER, connectionId: CONNECTION_ID, domain: "acme.com" });

    expect(createMembership).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledOnce();
  });
});

describe("given a person signing in through a connection for the first time", () => {
  describe("when the connection's organization has verified the domain of their address", () => {
    /** @scenario "An SSO sign-in on an organization's verified domain confirms the address" */
    it("confirms the address the account holds, and a second sign-in leaves it confirmed", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

      await admit(parts);
      await admit(parts);

      expect(parts.account.emailVerified).toBe(true);
      expect(parts.markEmailConfirmed).toHaveBeenNthCalledWith(1, {
        userId: USER.id,
        email: USER.email,
      });
      await expect(parts.markEmailConfirmed.mock.results[1]?.value).resolves.toBe(
        "already_confirmed",
      );
    });

    it("still admits the person when the confirmation itself fails", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });
      parts.markEmailConfirmed.mockRejectedValueOnce(new Error("store unavailable"));

      await admit(parts);

      expect(parts.account.emailVerified).toBe(false);
      expect(parts.createMembership).toHaveBeenCalledOnce();
      expect(log.warn).toHaveBeenCalled();
    });
  });

  describe("when the address is on a domain the organization has not verified", () => {
    /** @scenario "An SSO sign-in for an address outside the organization's verified domains leaves it unconfirmed" */
    it("leaves the address unconfirmed and asks user nothing", async () => {
      const parts = serviceOver({ row: connection({ arrivalPolicy: "admit" }) });

      await parts.service.admit({
        user: { ...USER, email: "ana@elsewhere.test" },
        connectionId: CONNECTION_ID,
        domain: "elsewhere.test",
      });

      expect(parts.account.emailVerified).toBe(false);
      expect(parts.markEmailConfirmed).not.toHaveBeenCalled();
    });
  });

  describe("when the domain's proof has lapsed", () => {
    it("leaves the address unconfirmed", async () => {
      const lapsed = { ...DOMAIN_PROOF, proofState: "LAPSED" as const, firstAbsentAtMs: 1 };
      const parts = serviceOver({ row: connection({ domainVerifications: [lapsed] }) });

      await admit(parts);

      expect(parts.markEmailConfirmed).not.toHaveBeenCalled();
    });
  });
});
