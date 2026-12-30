/**
 * An agent bans sign-up email domains after its operator approved them with a passkey (ADR-218),
 * through the real organization module, on Postgres when `LANGWATCH_TEST_DATABASE_URL` names one
 * and on the memory twins always.
 * @see modules/staff-access/specs/staff-access-ban-domain.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import { STAFF_ACCESS_PLATFORM_SCOPES, STAFF_ACCESS_SCOPES } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { StaffAccessDoorSession } from "@langwatch/staff-access-contract";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import { staffAccessRest } from "../../transport/staff-access.rest.ts";
import {
  organizationsInMemory,
  organizationsOver,
} from "./support/staff-access-organization-store.ts";
import {
  AGENT_IP,
  OLIVIA,
  PEDRO,
  requestBody,
  staffAccessWorld,
  VERIFIER,
  type StaffAccessWorld,
} from "./support/staff-access-world.ts";

type Organizations = Readonly<{ organizations: OrganizationApi; stop: () => Promise<void> }>;
type Backend = Readonly<{
  name: string;
  repositories: () => StaffAccessRepositories;
  organizations: () => Promise<Organizations>;
}>;
type Agent = Awaited<ReturnType<StaffAccessWorld["enrol"]>>;

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

function requestFrom({ bearer }: { bearer: string }): Request {
  const request = new Request(
    "https://app.langwatch.test/api/staff-access/ops/banned-email-domains",
    { headers: { authorization: `Bearer ${bearer}`, "user-agent": "langwatch-cli" } },
  );
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: AGENT_IP });
  return request;
}

async function doorSession({
  w,
  answer,
}: {
  w: StaffAccessWorld;
  answer: { opsToken?: string | undefined };
}): Promise<StaffAccessDoorSession> {
  const caller = await w.app.staffAccessDoor.identify?.({
    request: requestFrom({ bearer: answer.opsToken ?? "" }),
  });
  return caller?.session as StaffAccessDoorSession;
}

function pendingBan({
  w,
  agent,
  domains = ["a.example"],
}: {
  w: StaffAccessWorld;
  agent: Agent;
  domains?: string[];
}) {
  return w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["signup:ban-domain"],
      bannedDomains: domains,
      reason: "Sign-up wave",
    }),
  });
}

/** Approved by Olivia with her passkey, redeemed, and read back through the door. */
async function liveBan({
  w,
  agent,
  domains = ["a.example"],
}: {
  w: StaffAccessWorld;
  agent: Agent;
  domains?: string[];
}) {
  const created = await pendingBan({ w, agent, domains });
  await w.approve({ choice: { requestId: created.requestId, spendApproved: false } });
  const answer = await w.app.redeem({
    session: agent.session,
    requestId: created.requestId,
    codeVerifier: VERIFIER,
  });
  return { requestId: created.requestId, answer, session: await doorSession({ w, answer }) };
}

/** A redeemed `ops:read` session, optionally approved for the functions given. */
async function liveRead({
  w,
  agent,
  functions,
}: {
  w: StaffAccessWorld;
  agent: Agent;
  functions?: string[];
}) {
  const created = await w.app.createRequest({
    session: agent.session,
    body: requestBody({ scopes: ["ops:read"], ...(functions ? { functions } : {}) }),
  });
  await w.approve({ choice: { requestId: created.requestId, spendApproved: false } });
  const answer = await w.app.redeem({
    session: agent.session,
    requestId: created.requestId,
    codeVerifier: VERIFIER,
  });
  return { session: await doorSession({ w, answer }) };
}

function scenarios(backend: Backend): void {
  let booted: Organizations | null = null;
  beforeEach(async () => {
    booted = await backend.organizations();
  });
  afterEach(async () => {
    await booted?.stop();
  });
  const organizations = (): OrganizationApi => {
    if (!booted) throw new Error("the organization module is booted before each test");
    return booted.organizations;
  };
  const world = () =>
    staffAccessWorld({ repositories: backend.repositories(), bans: organizations() });
  /** The domains these tests' operators banned; a shared database may hold others. */
  const bannedNames = async () =>
    (await organizations().findBannedEmailDomains())
      .filter(({ bannedBy }) => [OLIVIA, PEDRO].includes(bannedBy.userId))
      .map(({ domain }) => domain);

  describe(`on ${backend.name}`, () => {
    /** @scenario "The approval page shows the domains to ban" */
    it("shows every domain to ban beside the reason", async () => {
      const w = world();
      const created = await pendingBan({
        w,
        agent: await w.enrol(),
        domains: ["a.example", "b.example"],
      });

      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: created.requestId,
      });

      expect(page).toMatchObject({
        scopes: ["signup:ban-domain"],
        bannedDomains: ["a.example", "b.example"],
        reason: "Sign-up wave",
        typedAccountEmailRequired: false,
      });
    });

    /** @scenario "The approval signs the domains as the ban will store them" */
    it("signs and shows a wildcard, a capital or a trailing dot as the stored name", async () => {
      const w = world();
      const created = await pendingBan({
        w,
        agent: await w.enrol(),
        domains: ["*.Spam-One.example.", "SPAM-ONE.EXAMPLE", "b.example"],
      });

      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: created.requestId,
      });

      expect(page.bannedDomains).toEqual(["spam-one.example", "b.example"]);
    });

    /** @scenario "A request naming a domain the ban would refuse is refused before approval" */
    it.each([
      ["com", "banned_email_domain_bare_suffix"],
      ["co.uk", "banned_email_domain_bare_suffix"],
      ["spam_one.example", "banned_email_domain_invalid"],
      ["already.example", "banned_email_domain_duplicate"],
      ["gmail.com", "banned_email_domain_mail_provider"],
    ])("refuses %s with %s and asks nobody", async (domain, code) => {
      const w = world();
      await organizations().banEmailDomains({
        domains: ["already.example"],
        reason: null,
        by: { kind: "operator", userId: PEDRO },
      });
      const agent = await w.enrol();

      await expect(
        codeOf(pendingBan({ w, agent, domains: ["fine.example", domain] })),
      ).resolves.toBe(code);
      await expect(
        w.repositories.requests.countSince({ requesterId: agent.requester.id, since: w.state.at }),
      ).resolves.toBe(0);
    });

    /** @scenario "The other operators' approval mail names the domains to ban" */
    it("tells the other operators which domains were approved, not an ops read", async () => {
      const w = world();
      const created = await pendingBan({
        w,
        agent: await w.enrol(),
        domains: ["a.example", "b.example"],
      });
      w.state.mail.length = 0;

      await w.approve({ choice: { requestId: created.requestId, spendApproved: false } });

      const approved = w.state.mail.find(
        (mail) => mail.subject === "An operator approved staff access",
      );
      expect(approved?.to).toBe(`${PEDRO}@langwatch.test`);
      expect(approved?.html).toContain("a.example, b.example");
      expect(approved?.html).toContain("A ban refuses new sign-ups across the installation");
      expect(approved?.html).not.toContain("ops read only");
    });

    /** @scenario "The approved session bans exactly the signed domains and ends" */
    it("bans a.example naming Olivia and the request, then ends the session", async () => {
      const w = world();
      const { requestId, session, answer } = await liveBan({ w, agent: await w.enrol() });
      expect(answer.opsToken).toEqual(expect.stringMatching(/^lwsa_/));
      expect(answer.apiKey).toBeUndefined();

      const result = await w.app.banEmailDomains({ session, body: { domains: ["a.example"] } });

      expect(result.banned).toMatchObject([
        {
          domain: "a.example",
          reason: "Sign-up wave",
          bannedBy: { userId: OLIVIA },
          via: "agent",
          staffAccessRequestId: requestId,
        },
      ]);
      await expect(bannedNames()).resolves.toEqual(["a.example"]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => event.permissions)).toEqual([["opsBanDomain:create"]]);
      expect(trail.map((event) => [event.status, event.errorCode])).toEqual([[200, null]]);
    });

    /** @scenario "A domain banned in Ops after approval does not spend the approval" */
    it("bans the other signed domain when one was banned in Ops meanwhile", async () => {
      const w = world();
      const domains = ["a.example", "b.example"];
      const { session, requestId } = await liveBan({ w, agent: await w.enrol(), domains });
      await organizations().banEmailDomains({
        domains: ["a.example"],
        reason: "Banned by hand first",
        by: { kind: "operator", userId: PEDRO },
      });

      const result = await w.app.banEmailDomains({ session, body: { domains } });

      expect(result.banned.map(({ domain }) => domain)).toEqual(["b.example"]);
      expect(result.alreadyBanned).toEqual(["a.example"]);
      expect((await bannedNames()).toSorted()).toEqual(domains);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
    });

    /** @scenario "An Ops ban landing while the agent's ban writes does not spend the approval" */
    it("bans the rest when an Ops ban lands just as the agent's ban writes", async () => {
      const real = organizations();
      const w = staffAccessWorld({
        repositories: backend.repositories(),
        bans: {
          findBannedEmailDomains: () => real.findBannedEmailDomains(),
          findListedBannedEmailDomains: (input) => real.findListedBannedEmailDomains(input),
          banEmailDomains: async (input) => {
            if (input.by.kind === "agent") {
              await real.banEmailDomains({
                domains: ["a.example"],
                reason: "Banned by hand meanwhile",
                by: { kind: "operator", userId: PEDRO },
              });
            }
            return real.banEmailDomains(input);
          },
        },
      });
      const domains = ["a.example", "b.example"];
      const { session } = await liveBan({ w, agent: await w.enrol(), domains });

      const result = await w.app.banEmailDomains({ session, body: { domains } });

      expect(result.banned).toMatchObject([{ domain: "b.example", via: "agent" }]);
      expect(result.alreadyBanned).toEqual(["a.example"]);
      const listed = await real.findBannedEmailDomains();
      expect(listed.find(({ domain }) => domain === "a.example")).toMatchObject({ via: "ops" });
    });

    /** @scenario "A body naming a domain the passkey did not sign is refused" */
    it("refuses b.example on an approval for a.example and bans nothing", async () => {
      const w = world();
      const { session } = await liveBan({ w, agent: await w.enrol() });

      await expect(
        codeOf(w.app.banEmailDomains({ session, body: { domains: ["b.example"] } })),
      ).resolves.toBe("staff_ban_domain_mismatch");
      await expect(
        codeOf(w.app.banEmailDomains({ session, body: { domains: ["a.example", "b.example"] } })),
      ).resolves.toBe("staff_ban_domain_mismatch");
      await expect(bannedNames()).resolves.toEqual([]);
    });

    /** @scenario "A second write on the same session is refused as ended" */
    it("refuses a second post on the same session as revoked", async () => {
      const w = world();
      const { session } = await liveBan({ w, agent: await w.enrol() });
      await w.app.banEmailDomains({ session, body: { domains: ["a.example"] } });

      await expect(
        codeOf(w.app.banEmailDomains({ session, body: { domains: ["a.example"] } })),
      ).resolves.toBe("staff_access_revoked");
      await expect(bannedNames()).resolves.toEqual(["a.example"]);
    });

    /** @scenario "Only a ban-domain session reaches the ban route" */
    it("answers opsBanDomain:create only to a ban-domain session", async () => {
      const w = world();
      const agent = await w.enrol();
      const ban = await liveBan({ w, agent });
      const read = await liveRead({ w, agent });
      const ask = (
        session: StaffAccessDoorSession,
        permission: "opsBanDomain:create" | "opsRead:view",
      ) =>
        w.app.staffAccessDoor.authorizePlatform?.({
          caller: { actor: null, scope: null, session } as never,
          permission,
        });

      expect(ask(ban.session, "opsBanDomain:create")).toEqual({ permitted: true });
      expect(ask(ban.session, "opsRead:view")).toEqual({ permitted: false });
      expect(ask(read.session, "opsBanDomain:create")).toEqual({ permitted: false });
      await expect(
        codeOf(w.app.banEmailDomains({ session: read.session, body: { domains: ["a.example"] } })),
      ).resolves.toBe("not_found");
      await expect(bannedNames()).resolves.toEqual([]);
    });

    /** @scenario "An approved agent reads the banned domains through an ops function" */
    it("answers the banned list to a session approved for signup.banned_domains", async () => {
      const w = world();
      await organizations().banEmailDomains({
        domains: ["spam-one.example"],
        reason: "Sign-up wave",
        by: { kind: "operator", userId: PEDRO },
      });
      const { session } = await liveRead({
        w,
        agent: await w.enrol(),
        functions: ["signup.banned_domains"],
      });

      const answer = await w.app.callFunction({
        session,
        name: "signup.banned_domains",
        input: {},
      });

      expect(answer.output).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            domain: "spam-one.example",
            reason: "Sign-up wave",
            bannedByUserId: PEDRO,
            via: "ops",
          }),
        ]),
      });
    });
  });
}

describe("an agent with no way to unban", () => {
  /** @scenario "An agent has no way to unban a domain" */
  it("holds no unban scope, door permission or route", () => {
    for (const scope of [...STAFF_ACCESS_SCOPES, ...STAFF_ACCESS_PLATFORM_SCOPES]) {
      expect(scope).not.toMatch(/unban/);
    }
    const routes = staffAccessRest
      .router()
      .routes.filter((route) => route.path.includes("banned-email-domains"));
    expect(routes.map(({ method, path, permission }) => ({ method, path, permission }))).toEqual([
      {
        method: "post",
        path: "/api/staff-access/ops/banned-email-domains",
        permission: "opsBanDomain:create",
      },
    ]);
    expect(staffAccessRest.router().routes.some((route) => /unban/i.test(route.operation))).toBe(
      false,
    );
  });
});

scenarios({
  name: "memory",
  repositories: () => MemoryStaffAccessRepositories.create(),
  organizations: organizationsInMemory,
});

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:staff-access:test:ban-domain"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

/** Every row these tests write belongs to the two test operators. */
async function removeTestRows(): Promise<void> {
  const prisma = connection?.client;
  if (!prisma) return;
  const owners = { in: [OLIVIA, PEDRO] };
  const requests = await prisma.staffAccessRequest.findMany({
    where: { ownerUserId: owners },
    select: { id: true },
  });
  await prisma.staffAccessEvent.deleteMany({
    where: { requestId: { in: requests.map((request) => request.id) } },
  });
  await prisma.staffAccessRequest.deleteMany({ where: { ownerUserId: owners } });
  await prisma.staffAccessRequester.deleteMany({ where: { ownerUserId: owners } });
  await prisma.staffAccessChallenge.deleteMany({ where: { userId: owners } });
  await prisma.bannedEmailDomain.deleteMany({ where: { bannedById: owners } });
}

describe.skipIf(!connection)("StaffAccessModule sign-up domain bans on Postgres", () => {
  beforeEach(removeTestRows);
  afterAll(async () => {
    await removeTestRows();
    await connection?.client.$disconnect();
  });

  scenarios({
    name: "Postgres",
    repositories: () => {
      if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
      return PostgresStaffAccessRepositories.create({ prisma: connection.client });
    },
    organizations: () => {
      if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
      return organizationsOver({ prisma: connection.client as never });
    },
  });
});
