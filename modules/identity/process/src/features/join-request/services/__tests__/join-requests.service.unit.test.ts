import type {
  DomainJoinSetting,
  JoinCandidateOrganization,
  JoinerRole,
  JoinRequestAggregateState,
} from "@langwatch/identity-contract";
import {
  DEFAULT_DOMAIN_JOIN_SETTING,
  emptyJoinRequest,
  JoinNotAvailableError,
  JoinRequestNotFoundError,
} from "@langwatch/identity-contract";
import { Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  JOIN_REJECTION_COOLDOWN_MS,
  type JoinMembership,
  type JoinOfferDismissals,
  type JoinSetting,
  type JoinSettingAudit,
} from "../../rules/join-requests-contract.rules.ts";
import { JoinRequestsService } from "../join-requests.service.ts";

/**
 * Everything AROUND the lifecycle: reveal discipline, abuse limits, the licence asymmetry and
 * how an approval becomes a membership. Spec: specs/identity/join-requests.feature,
 * join-matching-and-privacy.feature, domain-auto-join.feature
 */

/** The shared counter, as the service takes it: a dependency rather than a mocked module. */
const rateLimitMock = vi.fn(
  async (_input: { key: string; windowSeconds: number; max: number }) => ({
    allowed: true,
    resetAt: NOW + 60_000,
  }),
);

const NOW = 1_700_000_000_000;

const acme: JoinCandidateOrganization = {
  organizationId: "org_acme",
  name: "Acme",
  domainJoin: "request",
  connectionAdmitsDomain: false,
  verifiedMembersOnDomain: 3,
  memberCount: 117,
  autoJoinDomains: [],
  domainProved: false,
};

const pendingState = (
  overrides: Partial<JoinRequestAggregateState> = {},
): JoinRequestAggregateState => ({
  ...emptyJoinRequest({ joinRequestId: "jreq_1" }),
  userId: "user_sam",
  organizationId: "org_acme",
  domain: "acme.com",
  state: "PENDING",
  ...overrides,
});

function harness({
  candidates = [acme],
  held = null,
  pending = null,
  lastRejectionAt = null,
  licensed = true,
  policyEntitled = true,
  isMember = false,
  memberOf,
  dismissedDomains = [],
  setting = { domainJoin: "request" as DomainJoinSetting, joinDomains: [] },
}: {
  candidates?: JoinCandidateOrganization[];
  held?: JoinRequestAggregateState | null;
  pending?: JoinRequestAggregateState | null;
  lastRejectionAt?: Date | null;
  licensed?: boolean;
  /** Whether this organization's PLAN carries the who-can-join control. */
  policyEntitled?: boolean;
  isMember?: boolean;
  /** Membership per organization; overrides `isMember`. */
  memberOf?: string[];
  dismissedDomains?: string[];
  setting?: { domainJoin: DomainJoinSetting; joinDomains: string[]; joinerRole?: JoinerRole };
} = {}) {
  const requests = {
    requestJoin: vi.fn(async (_command: Record<string, unknown>) => []),
    approveJoin: vi.fn(async (_command: Record<string, unknown>) => []),
    rejectJoin: vi.fn(async (_command: Record<string, unknown>) => []),
    withdrawJoin: vi.fn(async () => []),
    expireJoin: vi.fn(async () => []),
  };
  const membership = {
    attachDefaultMembership: vi.fn(async (_command: Record<string, unknown>) => undefined),
    isMember: vi.fn(async ({ organizationId }: { organizationId: string }) =>
      memberOf ? memberOf.includes(organizationId) : isMember,
    ),
    memberOrganizationIds: vi.fn(async ({ organizationIds }: { organizationIds: string[] }) =>
      organizationIds.filter((id) => (memberOf ? memberOf.includes(id) : isMember)),
    ),
  } satisfies JoinMembership;
  const settings = {
    // Most cases leave the joiner role unset, as rows written before the field were.
    read: vi.fn(async () => setting as Awaited<ReturnType<JoinSetting["read"]>>),
    write: vi.fn(async () => undefined),
  } satisfies JoinSetting;
  const rejectedAt = lastRejectionAt
    ? Temporal.Instant.fromEpochMilliseconds(lastRejectionAt.getTime())
    : null;
  const reads = {
    getRequest: vi.fn(async () => {
      if (!held) throw new JoinRequestNotFoundError("no such request");
      return held;
    }),
    getPendingRequest: vi.fn(async () => {
      if (!pending) throw new JoinRequestNotFoundError("nothing pending");
      return pending;
    }),
    getLastRejectionAt: vi.fn(async () => {
      if (!rejectedAt) throw new JoinRequestNotFoundError("never rejected");
      return rejectedAt;
    }),
    findPendingForOrganization: vi.fn(async () => []),
    findPendingForUser: vi.fn(async () => []),
    findAutomaticJoinsForOrganization: vi.fn(async () => []),
    findApprovedForOrganization: vi.fn(async () => []),
  };
  const dismissals = {
    dismissedDomains: vi.fn(async () => dismissedDomains),
    dismiss: vi.fn(async () => undefined),
  } satisfies JoinOfferDismissals;
  const audit = { joiningChanged: vi.fn(async () => undefined) } satisfies JoinSettingAudit;
  const autoJoinLicensed = vi.fn(async () => licensed);
  const joinPolicyEntitled = vi.fn(async () => policyEntitled);

  const service = JoinRequestsService.create({
    rateLimit: rateLimitMock,
    requests: requests as never,
    reads,
    candidates: {
      findCandidateOrganizations: vi.fn(async () => candidates),
      getCandidateOrganization: vi.fn(async ({ organizationId }: { organizationId: string }) => {
        const candidate = candidates.find((row) => row.organizationId === organizationId);
        if (!candidate) throw new JoinNotAvailableError("not a candidate");
        return candidate;
      }),
    },
    membership,
    settings,
    dismissals,
    audit,
    autoJoinLicensed,
    joinPolicyEntitled,
    now: () => NOW,
  });

  return {
    service,
    requests,
    membership,
    settings,
    reads,
    dismissals,
    audit,
    autoJoinLicensed,
    joinPolicyEntitled,
  };
}

beforeEach(() => {
  rateLimitMock.mockReset();
  rateLimitMock.mockResolvedValue({ allowed: true, resetAt: NOW + 60_000 });
});

describe("given somebody who already belongs to one of the matches", () => {
  const acmeLabs: JoinCandidateOrganization = {
    ...acme,
    organizationId: "org_acme_labs",
    name: "Acme Labs",
  };

  describe("when the organizations open to their address are looked up", () => {
    /** @scenario An organization I am already in is not offered, and the others still are */
    it("offers the one they are not in and never the one they are", async () => {
      const { service } = harness({
        candidates: [acme, acmeLabs],
        memberOf: ["org_acme"],
      });

      const decision = await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      // Belonging somewhere is not a reason to be told nothing: the second
      // organization is a real thing to ask for, and the offer is the only
      // way they would learn it exists.
      expect(decision.outcome).toBe("ask");
      const offered =
        decision.outcome === "ask"
          ? decision.organizations.map((entry) => entry.organizationId)
          : [];
      expect(offered).toEqual(["org_acme_labs"]);
    });

    /** @scenario An organization I am already in is not offered, and the others still are */
    it("answers the universal nothing when the only match is one they are in", async () => {
      const { service } = harness({
        candidates: [acme],
        memberOf: ["org_acme"],
      });

      const decision = await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      // The same nothing every other closed door gives. An "ask to join"
      // beside the workspace somebody is already using reads as the product
      // not knowing who they are, and asking could only ever be refused.
      expect(decision).toEqual({ outcome: "none" });
    });

    /** @scenario A member of the organization whose identity provider owns the domain is offered nothing on it */
    it("offers nothing else on the domain to a member of its single sign-on owner", async () => {
      const { service } = harness({
        candidates: [{ ...acme, connectionAdmitsDomain: true }, acmeLabs],
        memberOf: ["org_acme"],
      });

      const decision = await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      expect(decision).toEqual({ outcome: "none" });
    });

    /** @scenario Two organizations on one domain are both offered to ask */
    it("asks about membership once for every candidate, not once per organization", async () => {
      const many = Array.from({ length: 120 }, (_, index) => ({
        ...acme,
        organizationId: `org_${index}`,
      }));
      const { service, membership } = harness({ candidates: many, memberOf: ["org_7"] });

      const decision = await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      expect(membership.memberOrganizationIds).toHaveBeenCalledTimes(1);
      expect(membership.isMember).not.toHaveBeenCalled();
      expect(decision.outcome === "ask" ? decision.organizations.length : 0).toBe(119);
    });
  });
});

describe("given an organization that was never offered", () => {
  describe("when it is named directly", () => {
    /** @scenario Asking for an organization that was never offered is refused as if it did not exist */
    it("refuses with the same code an unknown organization gives", async () => {
      const { service } = harness({ candidates: [] });

      await expect(
        service.request({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
          organizationId: "org_secret",
        }),
      ).rejects.toMatchObject({ code: "join_not_available" });
    });

    /** @scenario A domain an identity provider owns names that organization and offers no other */
    it("refuses a workspace beside the domain's single sign-on owner identically", async () => {
      const { service } = harness({
        candidates: [{ ...acme, organizationId: "org_owner", connectionAdmitsDomain: true }, acme],
      });

      await expect(
        service.request({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
          organizationId: "org_acme",
        }),
      ).rejects.toMatchObject({ code: "join_not_available" });
    });

    it("refuses an organization that turned joining off identically", async () => {
      const { service } = harness({
        candidates: [{ ...acme, domainJoin: "off" }],
      });

      await expect(
        service.request({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
          organizationId: "org_acme",
        }),
      ).rejects.toMatchObject({ code: "join_not_available" });
    });
  });
});

describe("given a signed-in member whose shell reads the offer on every page", () => {
  describe("when the lookup limiter is spent", () => {
    /** @scenario Moving between pages does not ask for the offer again */
    it("still answers the offer", async () => {
      rateLimitMock.mockResolvedValue({ allowed: false, resetAt: Date.now() + 90_000 });
      const { service } = harness({ candidates: [acme] });

      const decision = await service.offerForSignedInUser({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      expect(decision.outcome).toBe("ask");
      expect(rateLimitMock).not.toHaveBeenCalled();
    });
  });
});

describe("given somebody asking too often", () => {
  describe("when the limiter refuses", () => {
    /** @scenario Asking is rate limited the way signing in is */
    it("refuses with the throttle code and says how long is left", async () => {
      rateLimitMock.mockResolvedValue({
        allowed: false,
        resetAt: Date.now() + 90_000,
      });
      const { service } = harness();

      await expect(
        service.request({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
          organizationId: "org_acme",
        }),
      ).rejects.toMatchObject({
        code: "join_request_throttled",
        // Read off the limiter's own answer, not guessed.
        meta: { retryAfterSeconds: expect.any(Number) },
      });
    });
  });
});

describe("given a person an administrator has rejected", () => {
  describe("when they ask again inside the cool-down", () => {
    /** @scenario A rejected person cannot immediately ask again */
    it("refuses with the throttle code, never a rejection code", async () => {
      const { service } = harness({
        lastRejectionAt: new Date(NOW - 60_000),
      });

      // The THROTTLE code on purpose: a person who could tell "you were
      // rejected" from "you are going too fast" has been told the rejection
      // the silent-ish ending keeps quiet.
      await expect(
        service.request({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
          organizationId: "org_acme",
        }),
      ).rejects.toMatchObject({ code: "join_request_throttled" });
    });
  });

  describe("when they ask after the cool-down", () => {
    it("opens a fresh request", async () => {
      const { service, requests } = harness({
        lastRejectionAt: new Date(NOW - JOIN_REJECTION_COOLDOWN_MS - 1),
      });

      const result = await service.request({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
        organizationId: "org_acme",
      });

      expect(result.state).toBe("PENDING");
      expect(requests.requestJoin).toHaveBeenCalledOnce();
    });
  });
});

describe("given an administrator approving a request", () => {
  describe("when the requester is not yet a member", () => {
    /** @scenario Membership lands through the same ledger an invitation uses */
    it("states the approval, then attaches the membership", async () => {
      const { service, requests, membership } = harness({
        held: pendingState(),
      });

      await service.approve({
        joinRequestId: "jreq_1",
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });

      expect(requests.approveJoin).toHaveBeenCalledWith(
        expect.objectContaining({
          joinRequestId: "jreq_1",
          resolvedBy: { type: "user", id: "user_ana" },
          // Derived, not minted: a retry after a partial failure has to be
          // the SAME command.
          commandId: "join-approve:jreq_1:user:user_ana",
        }),
      );
      expect(membership.attachDefaultMembership).toHaveBeenCalledWith({
        userId: "user_sam",
        organizationId: "org_acme",
        joinRequestId: "jreq_1",
        commandId: "join-approve:jreq_1:user:user_ana",
        approvedByUserId: "user_ana",
        role: "MEMBER",
        origin: "web",
      });
    });
  });

  describe("when the requester joined by invitation while it was open", () => {
    /** @scenario Approving somebody who is already a member resolves the request and adds nothing */
    it("resolves the request and attaches no second membership", async () => {
      const { service, requests, membership } = harness({
        held: pendingState(),
        isMember: true,
      });

      await service.approve({
        joinRequestId: "jreq_1",
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });

      expect(requests.approveJoin).toHaveBeenCalledOnce();
      expect(membership.attachDefaultMembership).not.toHaveBeenCalled();
    });
  });

  describe("when the request belongs to another organization", () => {
    /** @scenario A request from another organization is not there to answer */
    it("refuses without revealing anything about the other organization", async () => {
      const { service, requests } = harness({
        held: pendingState({ organizationId: "org_elsewhere" }),
      });

      await expect(
        service.approve({
          joinRequestId: "jreq_1",
          organizationId: "org_acme",
          adminUserId: "user_ana",
        }),
      ).rejects.toMatchObject({ code: "join_request_not_found" });
      expect(requests.approveJoin).not.toHaveBeenCalled();
    });
  });
});

describe("given an administrator rejecting a request", () => {
  describe("when they reject it", () => {
    it("records no reason and tells the requester nothing about who decided", async () => {
      const { service, requests } = harness({ held: pendingState() });

      await service.reject({
        joinRequestId: "jreq_1",
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });

      // Pinned before the absence check below: `not.toHaveProperty` on an
      // `undefined` command passes for the wrong reason, so the test would
      // stay green if the rejection stopped stating anything at all.
      expect(requests.rejectJoin).toHaveBeenCalledTimes(1);
      const [command] = requests.rejectJoin.mock.calls[0] ?? [];
      expect(command).not.toHaveProperty("reason");
    });
  });
});

describe("given a domain that admits colleagues automatically", () => {
  describe("when a verified colleague arrives", () => {
    /** @scenario A verified colleague joins an opted-in organization immediately */
    it("makes the request and approves it by policy in one move", async () => {
      const { service, requests, membership } = harness({
        candidates: [
          {
            ...acme,
            domainJoin: "auto",
            autoJoinDomains: ["acme.com"],
            domainProved: true,
          },
        ],
      });

      const joined = await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      expect(joined.organization?.organizationId).toBe("org_acme");
      // Not a second mechanism: the same request, approved by policy the
      // moment it is made. What differs is only who resolves it.
      expect(requests.requestJoin).toHaveBeenCalledOnce();
      expect(requests.approveJoin).toHaveBeenCalledWith(
        expect.objectContaining({
          resolvedBy: { type: "policy", id: "domain-auto" },
        }),
      );
      expect(membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user_sam",
          organizationId: "org_acme",
          joinRequestId: expect.any(String),
          commandId: expect.stringContaining("join-approve:"),
          approvedByUserId: null,
        }),
      );
    });
  });

  describe("when single sign-on has already made somebody a member", () => {
    /** @scenario "Single sign-on records the arrival it admitted" */
    it("records it as a request the sso-arrival policy approved, naming the connection", async () => {
      const { service, requests, membership } = harness({ isMember: true });

      await service.recordSsoArrival({
        userId: "user_ivy",
        organizationId: "org_acme",
        domain: "acme.com",
        connectionId: "conn_okta",
      });

      expect(requests.requestJoin).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: "conn_okta",
          matchedVia: "sso-connection-domain",
          notifyAdmins: false,
        }),
      );
      expect(requests.approveJoin).toHaveBeenCalledWith(
        expect.objectContaining({ resolvedBy: { type: "policy", id: "sso-arrival" } }),
      );
      expect(membership.attachDefaultMembership).not.toHaveBeenCalled();
    });
  });

  describe("when the deployment is unlicensed", () => {
    /** @scenario Losing the license stops automatic joining without stranding members */
    it("admits nobody automatically and leaves asking available", async () => {
      const { service, requests } = harness({
        licensed: false,
        candidates: [
          {
            ...acme,
            domainJoin: "auto",
            autoJoinDomains: ["acme.com"],
            domainProved: true,
          },
        ],
      });

      expect(
        await service.joinAutomaticallyIfAdmitted({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
        }),
      ).toEqual({ organization: null });
      expect(requests.approveJoin).not.toHaveBeenCalled();

      // Asking still works: the gate holds `auto` and lets `request` through.
      const decision = await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });
      expect(decision.outcome).toBe("ask");
    });
  });
});

describe("given an organization whose plan does not carry the joining control", () => {
  describe("when the administrator opens the door to people who ask", () => {
    /** @scenario Opening the door needs the plan that carries it */
    /** @scenario The refusal holds at the boundary, not only on the screen */
    it("refuses with the plan's own code and writes nothing", async () => {
      const { service, settings } = harness({
        policyEntitled: false,
        setting: { domainJoin: "off", joinDomains: [] },
      });

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "request",
          domains: [],
        }),
      ).rejects.toMatchObject({ code: "join_policy_not_licensed" });
      expect(settings.write).not.toHaveBeenCalled();
    });
  });

  describe("when the administrator opens the door to a whole domain", () => {
    /** @scenario Opening the door needs the plan that carries it */
    it("refuses on the plan before it ever asks about the domain", async () => {
      const { service, autoJoinLicensed } = harness({
        policyEntitled: false,
        setting: { domainJoin: "off", joinDomains: [] },
      });

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "auto",
          domains: ["acme.com"],
        }),
      ).rejects.toMatchObject({ code: "join_policy_not_licensed" });
      // The plan is the cheapest thing to fix and the first thing checked, so
      // the deployment licence is never consulted for an organization that
      // cannot hold the control anyway.
      expect(autoJoinLicensed).not.toHaveBeenCalled();
    });
  });

  describe("when the administrator closes a door that is already open", () => {
    /** @scenario Closing the door is never refused for the plan */
    it("saves, so a lapsed plan is never a door that cannot be shut", async () => {
      const { service, settings, joinPolicyEntitled } = harness({
        policyEntitled: false,
        setting: { domainJoin: "auto", joinDomains: ["acme.com"] },
      });

      await service.setJoining({
        actorUserId: "user_admin",
        organizationId: "org_acme",
        domainJoin: "off",
        domains: [],
      });

      expect(settings.write).toHaveBeenCalledWith({
        organizationId: "org_acme",
        domainJoin: "off",
        joinDomains: [],
      });
      expect(joinPolicyEntitled).not.toHaveBeenCalled();
    });
  });

  describe("when the administrator saves the setting they already had", () => {
    /** @scenario Closing the door is never refused for the plan */
    it("is not refused, because nothing was opened", async () => {
      const { service, settings } = harness({
        policyEntitled: false,
        candidates: [{ ...acme, domainProved: true }],
        setting: { domainJoin: "auto", joinDomains: ["acme.com"] },
      });

      await service.setJoining({
        actorUserId: "user_admin",
        organizationId: "org_acme",
        domainJoin: "auto",
        domains: ["acme.com"],
      });

      expect(settings.write).toHaveBeenCalled();
    });
  });

  describe("when the administrator adds a domain to a door already open", () => {
    /** @scenario Opening the door needs the plan that carries it */
    it("refuses, because another domain is more people let in", async () => {
      const { service, settings } = harness({
        policyEntitled: false,
        setting: { domainJoin: "auto", joinDomains: ["acme.com"] },
      });

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "auto",
          domains: ["acme.com", "acme.co.uk"],
        }),
      ).rejects.toMatchObject({ code: "join_policy_not_licensed" });
      expect(settings.write).not.toHaveBeenCalled();
    });
  });
});

describe("given an administrator turning automatic joining on", () => {
  describe("when the deployment is unlicensed", () => {
    /** @scenario An unlicensed deployment cannot turn automatic joining on */
    it("refuses, and asking to join stays available", async () => {
      const { service, settings } = harness({ licensed: false });

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "auto",
          domains: ["acme.com"],
        }),
      ).rejects.toMatchObject({ code: "join_auto_not_licensed" });
      expect(settings.write).not.toHaveBeenCalled();
    });
  });

  describe("when the domain is a public email provider", () => {
    /** @scenario A public email domain cannot be turned on at all */
    it("refuses without listing what counts as one", async () => {
      const { service } = harness();

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "auto",
          domains: ["gmail.com"],
        }),
      ).rejects.toMatchObject({ code: "join_auto_domain_unproven" });
    });
  });

  describe("when the domain has not been proved", () => {
    /** @scenario Turning it on names the domain and needs the domain proved */
    it("refuses however many members hold addresses on it", async () => {
      // Four verified members and still no: receiving mail on a domain is
      // not controlling it, and nobody gates the automatic path.
      const { service } = harness({
        candidates: [{ ...acme, verifiedMembersOnDomain: 4, domainProved: false }],
      });

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "auto",
          domains: ["acme.com"],
        }),
      ).rejects.toMatchObject({ code: "join_auto_domain_unproven" });
    });
  });

  describe("when an identity provider already admits the domain", () => {
    /** @scenario An organization whose identity provider admits people cannot turn it on */
    it("refuses, because the connection's own provisioning is the way in", async () => {
      const { service } = harness({
        candidates: [{ ...acme, connectionAdmitsDomain: true }],
      });

      await expect(
        service.setJoining({
          actorUserId: "user_admin",
          organizationId: "org_acme",
          domainJoin: "auto",
          domains: ["acme.com"],
        }),
      ).rejects.toMatchObject({ code: "join_auto_connection_admits" });
    });
  });

  describe("when everything checks out", () => {
    it("saves the setting with the named domain", async () => {
      // Proved is what lets the door open: the record or file ceremony, an
      // attestation, or a licence — never a count of members.
      const { service, settings } = harness({
        candidates: [{ ...acme, domainProved: true }],
      });

      const result = await service.setJoining({
        actorUserId: "user_admin",
        organizationId: "org_acme",
        domainJoin: "auto",
        domains: ["  ACME.com "],
      });

      expect(settings.write).toHaveBeenCalledWith({
        organizationId: "org_acme",
        domainJoin: "auto",
        joinDomains: ["acme.com"],
      });
      // Both values and both domain lists, because the audit row the caller
      // writes has to say what it was as well as what it became.
      expect(result).toEqual({
        previous: "request",
        next: "auto",
        previousDomains: [],
        nextDomains: ["acme.com"],
      });
    });
  });

  describe("when it is turned back off", () => {
    /** @scenario Turning it off stops future joins and touches nobody already in */
    it("clears the domains it named", async () => {
      const { service, settings } = harness({
        setting: { domainJoin: "auto", joinDomains: ["acme.com"] },
      });

      await service.setJoining({
        actorUserId: "user_admin",
        organizationId: "org_acme",
        domainJoin: "request",
        domains: ["acme.com"],
      });

      // A setting flipped back on later must name its domains again,
      // deliberately, rather than inherit a decision from months ago.
      expect(settings.write).toHaveBeenCalledWith({
        organizationId: "org_acme",
        domainJoin: "request",
        joinDomains: [],
      });
    });
  });
});

describe("given a pending request and an invitation crossing it", () => {
  describe("when an administrator sends a formal invitation", () => {
    /** @scenario An invitation answers a pending request and supersedes it */
    it("resolves the request as approved by the invitation, attaching nothing", async () => {
      const { service, requests, membership } = harness({
        pending: pendingState(),
      });

      await service.resolveByInvitation({
        userId: "user_sam",
        organizationId: "org_acme",
        inviteId: "inv_1",
      });

      expect(requests.approveJoin).toHaveBeenCalledWith(
        expect.objectContaining({
          resolvedBy: { type: "invite", id: "inv_1" },
        }),
      );
      // The invitation's own acceptance attaches membership, with the role
      // and teams IT carries. This only closes the request.
      expect(membership.attachDefaultMembership).not.toHaveBeenCalled();
    });
  });

  describe("when the person accepts an invitation instead", () => {
    /** @scenario Accepting any invitation withdraws the same person's pending request */
    it("withdraws the request, naming the invitation as the cause", async () => {
      const { service, requests } = harness({ pending: pendingState() });

      await service.withdrawOnInvitationAccepted({
        userId: "user_sam",
        organizationId: "org_acme",
      });

      expect(requests.withdrawJoin).toHaveBeenCalledWith(
        expect.objectContaining({ cause: "invite-accepted" }),
      );
    });
  });

  describe("when there is no open request", () => {
    /** @scenario A pending request never blocks an invitation */
    it("does nothing at all, in either direction", async () => {
      const { service, requests } = harness({ pending: null });

      await service.resolveByInvitation({
        userId: "user_sam",
        organizationId: "org_acme",
        inviteId: "inv_1",
      });
      await service.withdrawOnInvitationAccepted({
        userId: "user_sam",
        organizationId: "org_acme",
      });

      expect(requests.approveJoin).not.toHaveBeenCalled();
      expect(requests.withdrawJoin).not.toHaveBeenCalled();
    });
  });
});

describe("given the lookup answering for a verified address", () => {
  describe("when the log line is written", () => {
    /** @scenario The lookup is rate limited and logged without the person in it */
    it("takes a limiter slot keyed to the caller", async () => {
      const { service } = harness();

      await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      expect(rateLimitMock).toHaveBeenCalledWith(
        expect.objectContaining({ key: "joinRequests.lookup:user_sam" }),
      );
    });
  });
});

describe("given an organization that admits its domain automatically", () => {
  const admitting: JoinCandidateOrganization = {
    ...acme,
    domainJoin: "auto",
    autoJoinDomains: ["acme.com"],
    domainProved: true,
  };

  describe("when a verified colleague walks in", () => {
    /** @scenario The automatic path is the same lifecycle, approved by policy */
    it("makes a request and resolves it against the same aggregate", async () => {
      const { service, requests } = harness({ candidates: [admitting] });

      await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      const [requested] = requests.requestJoin.mock.calls[0]!;
      const [approved] = requests.approveJoin.mock.calls[0]!;
      // The SAME request, on the same aggregate and the same tenant, which is
      // what puts it in the same panel and the same history as an approval
      // somebody clicked. Only the resolver differs.
      expect(approved.joinRequestId).toBe(requested.joinRequestId);
      expect(approved.tenantId).toBe(requested.tenantId);
      expect(approved.organizationId).toBe("org_acme");
      expect(approved.resolvedBy).toEqual({
        type: "policy",
        id: "domain-auto",
      });
    });

    /** @scenario The automatic path is the same lifecycle, approved by policy */
    it("records the policy rather than a person as what resolved it", async () => {
      const { service, requests, membership } = harness({
        candidates: [admitting],
      });

      await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      const [approved] = requests.approveJoin.mock.calls[0]!;
      expect((approved.resolvedBy as { type: string }).type).not.toBe("user");
      // And nobody is named as the approver on the membership either.
      expect(membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({ approvedByUserId: null }),
      );
    });

    /** @scenario Walking in still grants only the default role */
    it("attaches the default membership and carries no role at all", async () => {
      const { service, membership } = harness({ candidates: [admitting] });

      await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      // No role is CHOSEN on the call and never will be: the seat is the joiner
      // seat for an arrival from the web, decided by the service (ADR-171 v6).
      const [attached] = vi.mocked(membership.attachDefaultMembership).mock.calls[0] ?? [];
      expect(Object.keys(attached ?? {}).toSorted()).toEqual([
        "approvedByUserId",
        "commandId",
        "joinRequestId",
        "organizationId",
        "origin",
        "role",
        "userId",
      ]);
      expect(attached).toMatchObject({ role: "MEMBER", origin: "web" });
    });
  });

  describe("when the address has not been verified", () => {
    /** @scenario An unverified address never walks in */
    it("admits nobody, and verifying is what changes that", async () => {
      const { service, requests, membership } = harness({
        candidates: [admitting],
      });

      expect(
        await service.joinAutomaticallyIfAdmitted({
          userId: "user_sam",
          verifiedEmail: null,
        }),
      ).toEqual({ organization: null });
      expect(requests.requestJoin).not.toHaveBeenCalled();
      expect(membership.attachDefaultMembership).not.toHaveBeenCalled();

      // The same person, the same organization, one address proved.
      const joined = await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });
      expect(joined.organization?.organizationId).toBe("org_acme");
    });
  });

  describe("when a second organization claims the same domain", () => {
    /** @scenario An ambiguous domain refuses to admit and falls back to asking */
    it("admits neither and offers both as somewhere to ask", async () => {
      const { service, requests } = harness({
        candidates: [admitting, { ...admitting, organizationId: "org_other", name: "Other" }],
      });

      expect(
        await service.joinAutomaticallyIfAdmitted({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
        }),
      ).toEqual({ organization: null });
      expect(requests.requestJoin).not.toHaveBeenCalled();

      // Guessing which company somebody works for is the one thing this must
      // never do, so the choice goes back to them.
      const decision = await service.lookup({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });
      expect(decision.outcome).toBe("ask");
      expect(
        decision.outcome === "ask"
          ? decision.organizations.map((offer) => offer.organizationId).toSorted()
          : [],
      ).toEqual(["org_acme", "org_other"]);
    });
  });
});

describe("given a newly created self-serve organization", () => {
  describe("when its joining setting is read", () => {
    /** @scenario Asking is the default and automatic is never inferred */
    it("lets colleagues ask, and admits nobody automatically", async () => {
      // Exactly what the column's own default produces, and nothing an
      // administrator has touched.
      const { service } = harness({
        candidates: [
          {
            ...acme,
            domainJoin: DEFAULT_DOMAIN_JOIN_SETTING,
            autoJoinDomains: [],
            verifiedMembersOnDomain: 5,
          },
        ],
      });

      expect(
        (
          await service.lookup({
            userId: "user_sam",
            verifiedEmail: "sam@acme.com",
          })
        ).outcome,
      ).toBe("ask");
      expect(
        await service.joinAutomaticallyIfAdmitted({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
        }),
      ).toEqual({ organization: null });
    });
  });
});

describe("given a deployment that has never held a genuine license", () => {
  describe("when a colleague asks to join and an administrator approves", () => {
    /** @scenario An unlicensed deployment still lets colleagues ask */
    it("opens the request, admits them, and never consults the license", async () => {
      const asking = harness({ licensed: false });

      const asked = await asking.service.request({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
        organizationId: "org_acme",
      });
      expect(asked.state).toBe("PENDING");

      const approving = harness({
        licensed: false,
        held: pendingState({ joinRequestId: asked.joinRequestId }),
      });
      await approving.service.approve({
        joinRequestId: asked.joinRequestId,
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });
      expect(approving.membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user_sam",
          organizationId: "org_acme",
        }),
      );

      // The gate holds AUTOMATIC joining and lets asking through, so nothing
      // on this path reads it at all.
      expect(asking.autoJoinLicensed).not.toHaveBeenCalled();
      expect(approving.autoJoinLicensed).not.toHaveBeenCalled();
    });
  });
});

describe("given somebody who asked rather than creating an organization", () => {
  describe("when the request is open", () => {
    /** @scenario No organization is created for somebody who did not ask for one */
    it("asks, and creates nothing on their behalf", async () => {
      const { service, requests, membership } = harness();

      const asked = await service.request({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
        organizationId: "org_acme",
      });

      expect(asked.state).toBe("PENDING");
      // The whole invariant: asking opens a request and nothing else. No
      // membership lands until somebody answers, and nothing on this path
      // mints an organization.
      expect(membership.attachDefaultMembership).not.toHaveBeenCalled();
      expect(requests.approveJoin).not.toHaveBeenCalled();
    });
  });

  describe("when they created a workspace while waiting and are then approved", () => {
    /** @scenario Approval reaches somebody who created a workspace while waiting */
    it("adds the second membership and tells them", async () => {
      // A member of their OWN new organization, and not of this one — which
      // is what `isMember` answers for the organization being approved.
      const { service, membership } = harness({
        held: pendingState(),
        isMember: false,
      });

      await service.approve({
        joinRequestId: "jreq_1",
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });

      expect(membership.attachDefaultMembership).toHaveBeenCalledWith({
        userId: "user_sam",
        organizationId: "org_acme",
        joinRequestId: "jreq_1",
        commandId: "join-approve:jreq_1:user:user_ana",
        approvedByUserId: "user_ana",
        role: "MEMBER",
        origin: "web",
      });
    });
  });
});

describe("given an existing account whose domain matches an organization", () => {
  describe("when the offer has never been waved away", () => {
    /** @scenario An existing user is offered their colleagues once, and can dismiss it */
    it("offers the organization", async () => {
      const { service } = harness();

      expect(
        (
          await service.offerForSignedInUser({
            userId: "user_sam",
            verifiedEmail: "sam@acme.com",
          })
        ).outcome,
      ).toBe("ask");
    });
  });

  describe("when they have dismissed it for that domain", () => {
    /** @scenario An existing user is offered their colleagues once, and can dismiss it */
    it("offers nothing again for that domain", async () => {
      const { service } = harness({ dismissedDomains: ["acme.com"] });

      expect(
        await service.offerForSignedInUser({
          userId: "user_sam",
          verifiedEmail: "sam@acme.com",
        }),
      ).toEqual({ outcome: "none" });
    });

    /** @scenario An existing user is offered their colleagues once, and can dismiss it */
    it("remembers the dismissal against that domain and no other", async () => {
      const { service, dismissals } = harness();

      await service.dismissOffer({
        userId: "user_sam",
        verifiedEmail: "Sam.J+news@Acme.com",
      });

      // Folded the way every other join decision folds an address, so a
      // dismissal and a match can never disagree about what the domain is.
      expect(dismissals.dismiss).toHaveBeenCalledWith({
        userId: "user_sam",
        domain: "acme.com",
      });
    });
  });
});

/**
 * THE SECOND DOOR: here a request exists because an account row appeared, a
 * person signing in through a connection whose arrivals answer is "wait".
 * Spec: specs/identity/join-requests.feature, "A request nobody clicked".
 */
describe("given a connection whose arrivals wait for approval", () => {
  describe("when somebody signs in through it for the first time", () => {
    /** @scenario "Somebody an identity provider admits but does not let straight in waits in the queue" */
    it("puts them in the queue and tells the administrators", async () => {
      const { service, requests } = harness();

      const made = await service.requestFromSsoArrival({
        userId: "user_sam",
        organizationId: "org_acme",
        domain: "acme.com",
      });

      expect(made).toMatchObject({ raised: true });
      expect(requests.requestJoin).toHaveBeenCalledTimes(1);
    });

    /** @scenario "The request a sign-in made is attributed to the system, not to the person" */
    it("records the system as what made it, and nobody as having asked", async () => {
      const { service, requests } = harness();

      await service.requestFromSsoArrival({
        userId: "user_sam",
        organizationId: "org_acme",
        domain: "acme.com",
      });

      const command = requests.requestJoin.mock.calls[0]?.[0];
      // "sam" pressed nothing. An audit page that named them as the asker
      // would be describing a decision nobody made.
      expect(command?.actor).toEqual({ type: "system", id: null });
      expect(command?.matchedVia).toBe("sso-connection-domain");
    });

    /** @scenario "An arrival is not re-asked the question the organization answered about strangers" */
    it("never consults the organization's join policy, which is about strangers", async () => {
      // Closed to people asking off the internet — and silent about its own
      // staff, who are who this path is for.
      const { service, requests, settings } = harness({
        candidates: [{ ...acme, domainJoin: "off" }],
        setting: { domainJoin: "off", joinDomains: [] },
      });

      const made = await service.requestFromSsoArrival({
        userId: "user_sam",
        organizationId: "org_acme",
        domain: "acme.com",
      });

      expect(made).toMatchObject({ raised: true });
      expect(requests.requestJoin).toHaveBeenCalledTimes(1);
      expect(settings.read).not.toHaveBeenCalled();
    });
  });

  describe("when the person was already rejected by an administrator", () => {
    /** @scenario "Somebody already rejected does not climb back into the queue when their account is touched" */
    it("makes no request and tells nobody", async () => {
      // A row appearing again is routine: a provider rotation, an unlink, the
      // account reconcile. None of them is "sam" asking a second time, and an
      // administrator who said no should not have to say it again.
      const { service, requests } = harness({
        lastRejectionAt: new Date(NOW - JOIN_REJECTION_COOLDOWN_MS / 2),
      });

      const made = await service.requestFromSsoArrival({
        userId: "user_sam",
        organizationId: "org_acme",
        domain: "acme.com",
      });

      expect(made).toEqual({ raised: false });
      expect(requests.requestJoin).not.toHaveBeenCalled();
    });

    it("lets them back in the queue once the cool-down has run out", async () => {
      const { service, requests } = harness({
        lastRejectionAt: new Date(NOW - JOIN_REJECTION_COOLDOWN_MS - 1),
      });

      const made = await service.requestFromSsoArrival({
        userId: "user_sam",
        organizationId: "org_acme",
        domain: "acme.com",
      });

      expect(made).toMatchObject({ raised: true });
      expect(requests.requestJoin).toHaveBeenCalledTimes(1);
    });
  });
});

describe("given somebody who has dismissed an offer", () => {
  /** @scenario "A dismissed offer reads exactly like no offer at all" */
  it("answers the same nothing a domain with no organization behind it answers", async () => {
    const { service } = harness({ dismissedDomains: ["acme.com"] });

    const dismissed = await service.offerForSignedInUser({
      userId: "user_sam",
      verifiedEmail: "sam@acme.com",
    });
    // The control: a domain nobody is behind. Anything that told these two
    // apart would say which domains have an organization behind them.
    const neverOffered = await service.offerForSignedInUser({
      userId: "user_sam",
      verifiedEmail: null,
    });

    expect(dismissed).toEqual({ outcome: "none" });
    expect(dismissed).toEqual(neverOffered);
  });

  /** @scenario "Saying no thanks is remembered for that domain and no other" */
  it("leaves an offer on a different address standing", async () => {
    const { service } = harness({ dismissedDomains: ["acme.com"] });

    const other = await service.offerForSignedInUser({
      userId: "user_sam",
      verifiedEmail: "sam@beta.example",
    });

    // Dismissal is per domain. A person who said "not this one" has said
    // nothing about the next.
    expect(other).not.toEqual({ outcome: "none" });
  });
});

describe("given an administrator saving the joining setting", () => {
  describe("when the save succeeds", () => {
    /** @scenario The setting change is itself audited */
    it("records the actor and both values before answering", async () => {
      const { service, audit } = harness({
        setting: { domainJoin: "off", joinDomains: [] },
      });

      const change = await service.setJoining({
        actorUserId: "user_ana",
        organizationId: "org_acme",
        domainJoin: "request",
        domains: [],
      });

      expect(change).toEqual({
        previous: "off",
        next: "request",
        previousDomains: [],
        nextDomains: [],
      });
      expect(audit.joiningChanged).toHaveBeenCalledWith({
        organizationId: "org_acme",
        actorUserId: "user_ana",
        change,
      });
    });
  });
});

describe("given the members area asking who walked in lately", () => {
  /** @scenario The admins are told after the fact, straight away */
  it("reads the automatic joins inside the fourteen-day notice window", async () => {
    const { service, reads } = harness();

    await service.automaticJoinsForOrganization({ organizationId: "org_acme" });

    expect(reads.findAutomaticJoinsForOrganization).toHaveBeenCalledWith({
      organizationId: "org_acme",
      resolvedAfterMs: NOW - 14 * 24 * 60 * 60 * 1000,
    });
  });
});

describe("given the seat newcomers receive (ADR-171)", () => {
  describe("when the administrator picks the Developer seat", () => {
    /** @scenario The joiner seat setting lands email joiners as Developers */
    it("saves it beside the door setting and reports both halves", async () => {
      const { service, settings } = harness({
        setting: { domainJoin: "request", joinDomains: [], joinerRole: "MEMBER" },
      });

      const change = await service.setJoining({
        actorUserId: "user_admin",
        organizationId: "org_acme",
        domainJoin: "request",
        domains: [],
        joinerRole: "DEVELOPER",
      });

      expect(settings.write).toHaveBeenCalledWith({
        organizationId: "org_acme",
        domainJoin: "request",
        joinDomains: [],
        joinerRole: "DEVELOPER",
      });
      expect(change).toMatchObject({ previousJoinerRole: "MEMBER", nextJoinerRole: "DEVELOPER" });
    });
  });

  describe("when a save names no seat", () => {
    /** @scenario The joiner seat setting is Full by default */
    it("keeps the seat already saved", async () => {
      const { service, settings } = harness({
        setting: { domainJoin: "request", joinDomains: [], joinerRole: "DEVELOPER" },
      });

      await service.setJoining({
        actorUserId: "user_admin",
        organizationId: "org_acme",
        domainJoin: "off",
        domains: [],
      });

      expect(settings.write).toHaveBeenCalledWith(
        expect.objectContaining({ joinerRole: "DEVELOPER" }),
      );
    });
  });
});

describe("given a request made from the terminal (langwatch login)", () => {
  describe("when a colleague asks to join from the welcome screen the device page sent them to", () => {
    /** @scenario A request made from the terminal lands as a Developer when approved */
    it("stamps the origin on the request it makes", async () => {
      const { service, requests } = harness();

      await service.request({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
        organizationId: "org_acme",
        origin: "cli",
      });

      expect(requests.requestJoin).toHaveBeenCalledWith(expect.objectContaining({ origin: "cli" }));
    });

    /** @scenario A request made on the web keeps the organisation's joiner seat */
    it("stamps a web origin when none is named, so every older caller is a web one", async () => {
      const { service, requests } = harness();

      await service.request({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
        organizationId: "org_acme",
      });

      expect(requests.requestJoin).toHaveBeenCalledWith(expect.objectContaining({ origin: "web" }));
    });
  });

  describe("when an administrator approves it with one click", () => {
    /** @scenario A request made from the terminal lands as a Developer when approved */
    it("lands a Developer although the joiner seat is Full, and says where the request came from", async () => {
      const { service, membership } = harness({
        held: pendingState({ origin: "cli" }),
        setting: {
          domainJoin: "request",
          joinDomains: [],
          joinerRole: "MEMBER",
        },
      });

      await service.approve({
        joinRequestId: "jreq_1",
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });

      expect(membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "DEVELOPER",
          origin: "cli",
          approvedByUserId: "user_ana",
        }),
      );
    });

    /** @scenario A request made on the web keeps the organisation's joiner seat */
    it("lands the joiner seat for a request made on the web", async () => {
      const { service, membership } = harness({
        held: pendingState({ origin: "web" }),
        setting: {
          domainJoin: "request",
          joinDomains: [],
          joinerRole: "DEVELOPER",
        },
      });

      await service.approve({
        joinRequestId: "jreq_1",
        organizationId: "org_acme",
        adminUserId: "user_ana",
      });

      expect(membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({ role: "DEVELOPER", origin: "web" }),
      );
    });
  });

  describe("when the door is automatic", () => {
    /** @scenario A request made from the terminal walks in as a Developer where the door is automatic */
    it("walks in as a Developer, deciding the seat from the request in hand rather than a row read back", async () => {
      const { service, requests, membership, reads } = harness({
        candidates: [
          {
            ...acme,
            domainJoin: "auto",
            autoJoinDomains: ["acme.com"],
            domainProved: true,
          },
        ],
        setting: {
          domainJoin: "auto",
          joinDomains: ["acme.com"],
          joinerRole: "MEMBER",
        },
      });

      const joined = await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
        origin: "cli",
      });

      expect(joined.organization?.organizationId).toBe("org_acme");
      expect(requests.requestJoin).toHaveBeenCalledWith(expect.objectContaining({ origin: "cli" }));
      // The projection row may not exist yet when the approval follows the
      // request in the same breath, so the seat is never read back from it.
      expect(reads.getRequest).not.toHaveBeenCalled();
      expect(membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "DEVELOPER",
          origin: "cli",
          approvedByUserId: null,
        }),
      );
    });

    /** @scenario Walking in still grants only the default role */
    it("keeps the joiner seat for an arrival from the web", async () => {
      const { service, membership } = harness({
        candidates: [
          {
            ...acme,
            domainJoin: "auto",
            autoJoinDomains: ["acme.com"],
            domainProved: true,
          },
        ],
        setting: {
          domainJoin: "auto",
          joinDomains: ["acme.com"],
          joinerRole: "MEMBER",
        },
      });

      await service.joinAutomaticallyIfAdmitted({
        userId: "user_sam",
        verifiedEmail: "sam@acme.com",
      });

      expect(membership.attachDefaultMembership).toHaveBeenCalledWith(
        expect.objectContaining({ role: "MEMBER", origin: "web" }),
      );
    });
  });

  describe("when an identity provider queued the arrival", () => {
    it("records the request as a web one, because no terminal made it", async () => {
      const { service, requests } = harness();

      await service.requestFromSsoArrival({
        userId: "user_sam",
        organizationId: "org_acme",
        domain: "acme.com",
      });

      expect(requests.requestJoin).toHaveBeenCalledWith(expect.objectContaining({ origin: "web" }));
    });
  });
});
