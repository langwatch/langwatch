/**
 * An agent acts on accounts and sign-up domains for a lease its operator approved once (ADR-219),
 * through the real account suspension and organization modules, on Postgres when
 * `LANGWATCH_TEST_DATABASE_URL` names one and on the memory twins always.
 * @see modules/staff-access/specs/staff-access-lease.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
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
import {
  organizationsInMemory,
  organizationsOver,
} from "./support/staff-access-organization-store.ts";
import { ownOrganizationOf } from "./support/staff-access-suspension-peers.ts";
import {
  AGENT_IP,
  codeOf,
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

const SAM = "user_lease_sam";
const TOM = "user_lease_tom";
const RITA = "user_lease_rita";
const LEASE_FUNCTIONS = ["signups.recent", "signup.banned_domains", "users.find"];

function requestFrom({ bearer }: { bearer: string }): Request {
  const request = new Request("https://app.langwatch.test/api/staff-access/ops/suspensions", {
    headers: { authorization: `Bearer ${bearer}`, "user-agent": "langwatch-cli" },
  });
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: AGENT_IP });
  return request;
}

async function doorSession({
  w,
  opsToken,
}: {
  w: StaffAccessWorld;
  opsToken: string | undefined;
}): Promise<StaffAccessDoorSession> {
  const caller = await w.app.staffAccessDoor.identify?.({
    request: requestFrom({ bearer: opsToken ?? "" }),
  });
  return caller?.session as StaffAccessDoorSession;
}

/** A person who signed up `hoursAgo` hours before now, alone in an organization of their own. */
function signUp({
  w,
  userId,
  hoursAgo = 1,
  email = `${userId}@${userId.replaceAll("_", "-")}.example`,
}: {
  w: StaffAccessWorld;
  userId: string;
  hoursAgo?: number;
  email?: string;
}): void {
  w.state.lease.signups.set(userId, { email, createdAt: w.state.at.subtract({ hours: hoursAgo }) });
}

async function pendingLease({
  w,
  leaseMinutes = 240,
}: {
  w: StaffAccessWorld;
  leaseMinutes?: number;
}) {
  const agent = await w.enrol();
  const created = await w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["ops:lease"],
      functions: LEASE_FUNCTIONS,
      reason: "Review new sign-ups",
      leaseMinutes,
    }),
  });
  return { agent, requestId: created.requestId };
}

/** Approved once by Olivia, redeemed, and read back through the door. */
async function liveLease({ w, leaseMinutes }: { w: StaffAccessWorld; leaseMinutes?: number }) {
  const { agent, requestId } = await pendingLease({
    w,
    ...(leaseMinutes === undefined ? {} : { leaseMinutes }),
  });
  await w.approve({ choice: { requestId, spendApproved: false } });
  const answer = await w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER });
  return {
    agent,
    requestId,
    answer,
    session: () => doorSession({ w, opsToken: answer.opsToken }),
  };
}

function scenarios(backend: Backend): void {
  let booted: Organizations | null = null;
  beforeEach(async () => {
    booted = await backend.organizations();
  });
  afterEach(async () => {
    await booted?.stop();
  });
  const world = () => {
    if (!booted) throw new Error("the organization module is booted before each test");
    return staffAccessWorld({ repositories: backend.repositories(), bans: booted.organizations });
  };
  const outcomesOf = (result: { outcomes: { userId: string; outcome: string; code?: string }[] }) =>
    Object.fromEntries(
      result.outcomes.map((outcome) => [outcome.userId, outcome.code ?? outcome.outcome]),
    );

  describe(`on ${backend.name}`, () => {
    /** @scenario "The approval page shows the lease length and the mail names it" */
    it("shows the 240 minute lease on the approval page and in Olivia's mail", async () => {
      const w = world();
      const { requestId } = await pendingLease({ w });

      const page = await w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId });

      expect(page).toMatchObject({ scopes: ["ops:lease"], leaseMinutes: 240 });
      expect(JSON.stringify(w.state.mail.at(-1))).toContain("4 hours");
    });

    /** @scenario "The lease starts at redeem and lasts the approved length" */
    it("mints only an ops token that lives 240 minutes from the redeem", async () => {
      const w = world();
      const { agent, requestId } = await pendingLease({ w });
      await w.approve({ choice: { requestId, spendApproved: false } });
      w.advance({ minutes: 30 });

      const answer = await w.app.redeem({
        session: agent.session,
        requestId,
        codeVerifier: VERIFIER,
      });

      expect(answer.opsToken).toBeDefined();
      expect(answer.apiKey).toBeUndefined();
      expect(answer.expiresAt).toBe(
        w.state.at.add({ minutes: 240 }).toString({ smallestUnit: "millisecond" }),
      );
    });

    /** @scenario "The door answers a lease the two write permissions and nothing else new" */
    it("permits opsSuspend:create and opsBanDomain:create, refuses opsRead:view and opsCopy:create", async () => {
      const w = world();
      const lease = await liveLease({ w });
      const caller = { actor: null, scope: null, session: await lease.session() };
      const permitted = async (permission: string) =>
        (
          await w.app.staffAccessDoor.authorizePlatform?.({
            caller,
            permission: permission as never,
          })
        )?.permitted;

      await expect(permitted("opsSuspend:create")).resolves.toBe(true);
      await expect(permitted("opsBanDomain:create")).resolves.toBe(true);
      await expect(permitted("opsRead:view")).resolves.toBe(false);
      await expect(permitted("opsCopy:create")).resolves.toBe(false);
    });

    /** @scenario "One lease suspends accounts in several calls with no second approval" */
    it("suspends Sam, then Tom in a second call, each naming the lease, and stays live", async () => {
      const w = world();
      signUp({ w, userId: SAM });
      signUp({ w, userId: TOM });
      const lease = await liveLease({ w });

      const first = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM] },
      });
      const second = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [TOM] },
      });

      expect(outcomesOf(first)).toEqual({ [SAM]: "suspended" });
      expect(outcomesOf(second)).toEqual({ [TOM]: "suspended" });
      const suspensions = await w.suspensions();
      for (const userId of [SAM, TOM]) {
        expect(suspensions.find((row) => row.userId === userId)?.actor).toMatchObject({
          kind: "agent",
          operatorUserId: OLIVIA,
          requestId: lease.requestId,
        });
      }
      const [row] = await w.repositories.requests.findById({ id: lease.requestId });
      expect(row?.revokedAt).toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId: lease.requestId });
      expect(trail.filter((event) => event.permissions.includes("opsSuspend:create"))).toHaveLength(
        2,
      );
    });

    /** @scenario "One lease bans domains in several calls with no second approval" */
    it("bans a.example, then b.example in a second call, each naming the lease", async () => {
      const w = world();
      const lease = await liveLease({ w });

      const first = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["a.example"] },
      });
      const second = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["b.example"] },
      });

      expect(first.banned.map(({ domain }) => domain)).toEqual(["a.example"]);
      expect(second.banned.map(({ domain }) => domain)).toEqual(["b.example"]);
      for (const ban of [...first.banned, ...second.banned]) {
        expect(ban).toMatchObject({ via: "agent", staffAccessRequestId: lease.requestId });
      }
      const [row] = await w.repositories.requests.findById({ id: lease.requestId });
      expect(row?.revokedAt).toBeNull();
    });

    /** @scenario "A lease suspends a domain's new accounts one by one, then bans the domain" */
    it("suspends Sam, then Tom, both on acme.example, then bans acme.example", async () => {
      const w = world();
      signUp({ w, userId: SAM, email: "sam@acme.example" });
      signUp({ w, userId: TOM, email: "tom@eu.acme.example" });
      const lease = await liveLease({ w });

      const sam = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM] },
      });
      const tom = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [TOM] },
      });
      const ban = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["acme.example"] },
      });

      expect(outcomesOf(sam)).toEqual({ [SAM]: "suspended" });
      expect(outcomesOf(tom)).toEqual({ [TOM]: "suspended" });
      expect(ban.banned.map(({ domain }) => domain)).toEqual(["acme.example"]);
      expect(ban.refused).toEqual([]);
    });

    /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
    it("refuses a ban of eu.acme.example and a suspend on it when acme.example is established", async () => {
      const w = world();
      signUp({ w, userId: SAM, email: "sam@eu.acme.example" });
      signUp({ w, userId: RITA, email: "rita@acme.example", hoursAgo: 72 });
      const lease = await liveLease({ w });

      const suspended = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM] },
      });
      const ban = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["eu.acme.example"] },
      });

      expect(outcomesOf(suspended)).toEqual({ [SAM]: "staff_lease_account_domain_in_use" });
      expect(ban.refused.map(({ code }) => code)).toEqual(["staff_lease_domain_established"]);
      expect(ban.banned).toEqual([]);
    });

    /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
    it("bans a domain 25 new accounts use and refuses one 26 use", async () => {
      const w = world();
      const onDomain = ({ domain, count }: { domain: string; count: number }) => {
        for (let index = 0; index < count; index++) {
          signUp({
            w,
            userId: `user_${domain.split(".")[0]}_${index}`,
            email: `p${index}@${domain}`,
          });
        }
      };
      onDomain({ domain: "quiet.example", count: 25 });
      onDomain({ domain: "busy.example", count: 26 });
      const lease = await liveLease({ w });

      const answer = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["quiet.example", "busy.example"] },
      });

      expect(answer.banned.map(({ domain }) => domain)).toEqual(["quiet.example"]);
      expect(answer.refused).toMatchObject([
        { domain: "busy.example", code: "staff_lease_domain_established" },
      ]);
    });

    /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
    it("suspends Sam beside 25 other new accounts on his domain and refuses Tom beside 26", async () => {
      const w = world();
      signUp({ w, userId: SAM, email: "sam@quiet.example" });
      signUp({ w, userId: TOM, email: "tom@busy.example" });
      for (let index = 0; index < 25; index++) {
        signUp({ w, userId: `user_quiet_${index}`, email: `p${index}@quiet.example` });
      }
      for (let index = 0; index < 26; index++) {
        signUp({ w, userId: `user_busy_${index}`, email: `p${index}@busy.example` });
      }
      const lease = await liveLease({ w });

      const result = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM, TOM] },
      });

      expect(outcomesOf(result)).toEqual({
        [SAM]: "suspended",
        [TOM]: "staff_lease_account_domain_in_use",
      });
    });

    /** @scenario "A refused account does not stop the others in the call" */
    it("suspends Sam and refuses Rita, 49 hours old, in the same call", async () => {
      const w = world();
      signUp({ w, userId: SAM });
      signUp({ w, userId: RITA, hoursAgo: 49 });
      const lease = await liveLease({ w });

      const result = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM, RITA] },
      });

      expect(outcomesOf(result)).toEqual({
        [SAM]: "suspended",
        [RITA]: "staff_lease_account_not_recent",
      });
      expect(w.state.suspension.deactivated.has(RITA)).toBe(false);
      const trail = await w.repositories.events.findByRequest({ requestId: lease.requestId });
      expect(trail.map(({ functionInput }) => JSON.parse(functionInput ?? "null"))).toEqual([
        { userIds: [SAM, RITA] },
      ]);
    });

    /** @scenario "A lease refuses what the ban itself refuses, domain by domain" */
    it("refuses gmail.com and co.uk by the ban's codes and bans c.example", async () => {
      const w = world();
      const lease = await liveLease({ w });

      const answer = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["gmail.com", "co.uk", "c.example"] },
      });

      expect(answer.banned.map(({ domain }) => domain)).toEqual(["c.example"]);
      expect(Object.fromEntries(answer.refused.map(({ domain, code }) => [domain, code]))).toEqual({
        "gmail.com": "banned_email_domain_mail_provider",
        "co.uk": "banned_email_domain_bare_suffix",
      });
    });

    /** @scenario "A call names one to ten targets" */
    it("refuses eleven targets before any write", async () => {
      const w = world();
      const lease = await liveLease({ w });
      const ids = Array.from({ length: 11 }, (_, index) => `user_lease_${index}`);
      const domains = Array.from({ length: 11 }, (_, index) => `d${index}.example`);

      await expect(
        codeOf(w.app.suspendAccount({ session: await lease.session(), body: { userIds: ids } })),
      ).resolves.toBe("staff_lease_batch_too_large");
      await expect(
        codeOf(w.app.banEmailDomains({ session: await lease.session(), body: { domains } })),
      ).resolves.toBe("staff_lease_batch_too_large");
      expect(await w.repositories.events.findByRequest({ requestId: lease.requestId })).toEqual([]);
    });

    /** @scenario "A lease stops at its hourly cap" */
    it("refuses the 31st account in an hour and counts domains apart", async () => {
      const w = world();
      const lease = await liveLease({ w });
      for (let call = 0; call < 3; call++) {
        const ids = Array.from({ length: 10 }, (_, index) => `user_lease_${call}_${index}`);
        await w.app.suspendAccount({ session: await lease.session(), body: { userIds: ids } });
      }

      await expect(
        codeOf(w.app.suspendAccount({ session: await lease.session(), body: { userIds: [SAM] } })),
      ).resolves.toBe("staff_lease_cap_reached");
      const bans = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: ["a.example"] },
      });
      expect(bans.banned).toHaveLength(1);
      w.advance({ minutes: 61 });
      signUp({ w, userId: SAM });
      const later = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM] },
      });
      expect(outcomesOf(later)).toEqual({ [SAM]: "suspended" });
    });

    /** @scenario "A lease stops at its hourly cap" */
    it("bans 12 domains in an hour and refuses the 13th", async () => {
      const w = world();
      const lease = await liveLease({ w });
      const domains = Array.from({ length: 13 }, (_, index) => `d${index}.example`);

      const first = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: domains.slice(0, 10) },
      });
      const second = await w.app.banEmailDomains({
        session: await lease.session(),
        body: { domains: domains.slice(10, 12) },
      });

      expect([...first.banned, ...second.banned]).toHaveLength(12);
      await expect(
        codeOf(
          w.app.banEmailDomains({
            session: await lease.session(),
            body: { domains: [domains[12]!] },
          }),
        ),
      ).resolves.toBe("staff_lease_cap_reached");
    });

    /** @scenario "Two calls at once cannot both take the last slot of the cap" */
    it("runs one of two five-account calls on the last five slots", async () => {
      const w = world();
      const lease = await liveLease({ w });
      for (const [call, size] of [10, 10, 5].entries()) {
        const ids = Array.from({ length: size }, (_, index) => `user_lease_${call}_${index}`);
        await w.app.suspendAccount({ session: await lease.session(), body: { userIds: ids } });
      }
      const fives = [0, 1].map((call) =>
        Array.from({ length: 5 }, (_, index) => `user_lease_late_${call}_${index}`),
      );
      const session = await lease.session();

      const codes = await Promise.all(
        fives.map((userIds) => codeOf(w.app.suspendAccount({ session, body: { userIds } }))),
      );

      expect(codes.filter((code) => code === "staff_lease_cap_reached")).toHaveLength(1);
      expect(codes.filter((code) => code === undefined)).toHaveLength(1);
    });

    /** @scenario "A revoked lease writes nothing" */
    it("refuses a suspend and a ban once Pedro revoked the lease", async () => {
      const w = world();
      signUp({ w, userId: SAM });
      const lease = await liveLease({ w });
      const session = await lease.session();
      await w.app.revokeSession({ ...w.operator(PEDRO), requestId: lease.requestId });

      await expect(codeOf(lease.session())).resolves.toBe("staff_access_revoked");
      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userIds: [SAM] } })),
      ).resolves.toBe("staff_access_revoked");
      await expect(
        codeOf(w.app.banEmailDomains({ session, body: { domains: ["a.example"] } })),
      ).resolves.toBe("staff_access_revoked");
      expect(w.state.suspension.deactivated.has(SAM)).toBe(false);
    });

    /** @scenario "A revoke during a call stops the rest of the call" */
    it("answers Tom as revoked when Pedro revokes while Sam is being suspended", async () => {
      const w = world();
      signUp({ w, userId: SAM });
      signUp({ w, userId: TOM });
      const lease = await liveLease({ w });
      w.state.suspension.beforeOperatorCheck = async () => {
        await w.app.revokeSession({ ...w.operator(PEDRO), requestId: lease.requestId });
      };

      const result = await w.app.suspendAccount({
        session: await lease.session(),
        body: { userIds: [SAM, TOM] },
      });

      expect(outcomesOf(result)[TOM]).toBe("staff_access_revoked");
      expect(w.state.suspension.deactivated.has(TOM)).toBe(false);
    });

    /** @scenario "An expired lease writes nothing" */
    it("refuses a suspend once the lease's minutes passed", async () => {
      const w = world();
      signUp({ w, userId: SAM, hoursAgo: 0 });
      const lease = await liveLease({ w, leaseMinutes: 60 });
      const session = await lease.session();
      w.advance({ minutes: 61 });

      await expect(codeOf(lease.session())).resolves.toBe("staff_access_expired");
      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userIds: [SAM] } })),
      ).resolves.toBe("staff_access_expired");
    });

    /** @scenario "A one-write approval still ends after its one write" */
    it("refuses a second post on an account:suspend session as revoked", async () => {
      const w = world();
      const agent = await w.enrol();
      const { requestId } = await w.app.createRequest({
        session: agent.session,
        body: requestBody({ scopes: ["account:suspend"], subjectUserIds: [SAM] }),
      });
      await w.approve({
        choice: { requestId, spendApproved: false, typedAccountEmail: `${SAM}@langwatch.test` },
      });
      const answer = await w.app.redeem({
        session: agent.session,
        requestId,
        codeVerifier: VERIFIER,
      });
      const session = await doorSession({ w, opsToken: answer.opsToken });
      await w.app.suspendAccount({ session, body: { userIds: [SAM] } });

      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userIds: [SAM] } })),
      ).resolves.toBe("staff_access_revoked");
    });

    /** @scenario "The agent reads recent sign-ups with what a lease may do to each" */
    it("lists Sam and Tom newest first with the guard's answer for each", async () => {
      const w = world();
      signUp({ w, userId: SAM, hoursAgo: 1 });
      signUp({ w, userId: TOM, hoursAgo: 3 });
      w.state.lease.otherMembers.set(ownOrganizationOf(TOM), 1);
      const lease = await liveLease({ w });

      const { output } = await w.app.callFunction({
        session: await lease.session(),
        name: "signups.recent",
        input: { sinceHours: 24 },
      });
      const answer = output as { items: { userId: string; leaseRefusal: string | null }[] };

      expect(answer.items.map(({ userId }) => userId)).toEqual([SAM, TOM]);
      expect(answer.items.map(({ leaseRefusal }) => leaseRefusal)).toEqual([
        null,
        "staff_lease_account_shared",
      ]);
      await expect(
        codeOf(
          w.app.callFunction({
            session: await lease.session(),
            name: "signups.recent",
            input: { sinceHours: 49 },
          }),
        ),
      ).resolves.toBe("staff_function_bad_input");
    });
  });
}

scenarios({
  name: "memory",
  repositories: () => MemoryStaffAccessRepositories.create(),
  organizations: organizationsInMemory,
});

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:staff-access:test:lease"),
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

describe.skipIf(!connection)("StaffAccessModule leases on Postgres", () => {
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
