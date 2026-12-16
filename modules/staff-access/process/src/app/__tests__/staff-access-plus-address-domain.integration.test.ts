import { randomUUID } from "node:crypto";

/**
 * An agent changes the plus-address allowlist after its operator approved the change with a
 * passkey (ADR-221), through the real organization module, on Postgres when
 * `LANGWATCH_TEST_DATABASE_URL` names one and on the memory twins always.
 * @see modules/staff-access/specs/staff-access-plus-address-domain.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi, PlusAddressChange } from "@langwatch/organization-contract";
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
    "https://app.langwatch.test/api/staff-access/ops/plus-address-domains",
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

function pendingChange({
  w,
  agent,
  change = "allow",
  domains = ["a.example"],
}: {
  w: StaffAccessWorld;
  agent: Agent;
  change?: PlusAddressChange;
  domains?: string[];
}) {
  return w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["signup:allow-plus-domain"],
      plusAddressDomains: domains,
      plusAddressChange: change,
      reason: "Team testing with plus addresses",
    }),
  });
}

/** Approved by Olivia with her passkey, redeemed, and read back through the door. */
async function liveChange({
  w,
  agent,
  change = "allow",
  domains = ["a.example"],
}: {
  w: StaffAccessWorld;
  agent: Agent;
  change?: PlusAddressChange;
  domains?: string[];
}) {
  const created = await pendingChange({ w, agent, change, domains });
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

/** A redeemed `ops:lease` session (ADR-219): it never reaches the allowlist. */
async function liveLease({ w, agent }: { w: StaffAccessWorld; agent: Agent }) {
  const created = await w.app.createRequest({
    session: agent.session,
    body: requestBody({ scopes: ["ops:lease"], reason: "Review new sign-ups" }),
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
    staffAccessWorld({ repositories: backend.repositories(), plusDomains: organizations() });
  /** Pedro allows domains on the Ops screen, each signature carrying a fresh nonce. */
  const allowInOps = (domains: string[], reason: string | null = null) =>
    organizations().changePlusAddressDomains({
      change: "allow",
      domains,
      reason,
      by: { kind: "operator", userId: PEDRO, nonce: randomUUID() },
    });
  /** Which of these names are allowlisted now. */
  const listed = (domains: string[]) =>
    organizations()
      .findListedPlusAddressDomains({ domains })
      .then((names) => names.toSorted());
  const entryOf = async (domain: string) =>
    (await organizations().findPlusAddressDomains()).domains.find((row) => row.domain === domain);

  describe(`on ${backend.name}`, () => {
    /** @scenario "The approval page shows the change and the domains" */
    it("shows the change and every domain beside the reason", async () => {
      const w = world();
      const agent = await w.enrol();
      const domains = ["a.example", "b.example"];
      const allow = await pendingChange({ w, agent, domains });
      await allowInOps(domains);
      const remove = await pendingChange({ w, agent, change: "remove", domains });

      const pageOf = (requestId: string) =>
        w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId });

      await expect(pageOf(allow.requestId)).resolves.toMatchObject({
        scopes: ["signup:allow-plus-domain"],
        organizationId: null,
        plusAddressChange: "allow",
        plusAddressDomains: domains,
        bannedDomains: [],
        reason: "Team testing with plus addresses",
      });
      await expect(pageOf(remove.requestId)).resolves.toMatchObject({
        plusAddressChange: "remove",
        plusAddressDomains: domains,
      });
    });

    /** @scenario "The other operators' approval mail names the change and the domains" */
    it("tells the other operators the change and the domains, not an ops read", async () => {
      const w = world();
      await allowInOps(["a.example"]);
      const created = await pendingChange({
        w,
        agent: await w.enrol(),
        change: "remove",
        domains: ["a.example"],
      });
      w.state.mail.length = 0;

      await w.approve({ choice: { requestId: created.requestId, spendApproved: false } });

      const approved = w.state.mail.find(
        (mail) => mail.subject === "An operator approved staff access",
      );
      expect(approved?.to).toBe(`${PEDRO}@langwatch.test`);
      expect(approved?.html).toContain("Stop letting plus addresses share an inbox");
      expect(approved?.html).toContain("a.example");
      expect(approved?.html).toContain(
        "Plus-address domains apply to new sign-ups across the installation",
      );
      expect(approved?.html).not.toContain("ops read only");
    });

    /** @scenario "The approved session allows exactly the signed domains and ends" */
    it("allows a.example naming Olivia and the agent, then ends the session", async () => {
      const w = world();
      const { requestId, session, answer } = await liveChange({ w, agent: await w.enrol() });
      expect(answer.opsToken).toEqual(expect.stringMatching(/^lwsa_/));
      expect(answer.apiKey).toBeUndefined();

      const result = await w.app.changePlusAddressDomains({
        session,
        change: "allow",
        body: { domains: ["a.example"] },
      });

      expect(result).toEqual({ change: "allow", changed: ["a.example"], unchanged: [] });
      await expect(entryOf("a.example")).resolves.toMatchObject({
        reason: "Team testing with plus addresses",
        allowedBy: { userId: OLIVIA },
        via: "agent",
        staffAccessRequestId: requestId,
      });
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => [event.method, event.path])).toEqual([
        ["POST", "/api/staff-access/ops/plus-address-domains"],
      ]);
      expect(trail.map((event) => event.permissions)).toEqual([["opsPlusDomain:manage"]]);
      expect(trail.map((event) => [event.status, event.errorCode])).toEqual([[200, null]]);
    });

    /** @scenario "The approved session removes exactly the signed domains and ends" */
    it("removes a.example with a delete, then ends the session", async () => {
      const w = world();
      await allowInOps(["a.example"]);
      const { requestId, session } = await liveChange({
        w,
        agent: await w.enrol(),
        change: "remove",
      });

      const result = await w.app.changePlusAddressDomains({
        session,
        change: "remove",
        body: { domains: ["a.example"] },
      });

      expect(result).toEqual({ change: "remove", changed: ["a.example"], unchanged: [] });
      await expect(listed(["a.example"])).resolves.toEqual([]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => event.method)).toEqual(["DELETE"]);
    });

    /** @scenario "A domain allowed in Ops after approval does not spend the approval" */
    it("allows the other signed domain when one was allowed in Ops meanwhile", async () => {
      const w = world();
      const domains = ["a.example", "b.example"];
      const { session, requestId } = await liveChange({ w, agent: await w.enrol(), domains });
      await allowInOps(["a.example"], "Allowed by hand first");

      const result = await w.app.changePlusAddressDomains({
        session,
        change: "allow",
        body: { domains },
      });

      expect(result).toEqual({ change: "allow", changed: ["b.example"], unchanged: ["a.example"] });
      await expect(listed(domains)).resolves.toEqual(domains);
      await expect(entryOf("a.example")).resolves.toMatchObject({
        reason: "Allowed by hand first",
        allowedBy: { userId: PEDRO },
        via: "ops",
      });
      await expect(entryOf("b.example")).resolves.toMatchObject({ via: "agent" });
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
    });

    /** @scenario "A body naming a domain the passkey did not sign is refused" */
    it("refuses b.example on an approval for a.example and changes nothing", async () => {
      const w = world();
      const { session } = await liveChange({ w, agent: await w.enrol() });

      await expect(
        codeOf(
          w.app.changePlusAddressDomains({
            session,
            change: "allow",
            body: { domains: ["b.example"] },
          }),
        ),
      ).resolves.toBe("staff_plus_domain_mismatch");
      await expect(
        codeOf(
          w.app.changePlusAddressDomains({
            session,
            change: "allow",
            body: { domains: ["a.example", "b.example"] },
          }),
        ),
      ).resolves.toBe("staff_plus_domain_mismatch");
      await expect(listed(["a.example", "b.example"])).resolves.toEqual([]);
    });

    /** @scenario "A method other than the signed change is refused" */
    it("refuses an allow on an approval to remove a.example and changes nothing", async () => {
      const w = world();
      await allowInOps(["a.example"]);
      const { session, requestId } = await liveChange({
        w,
        agent: await w.enrol(),
        change: "remove",
      });

      await expect(
        codeOf(
          w.app.changePlusAddressDomains({
            session,
            change: "allow",
            body: { domains: ["a.example"] },
          }),
        ),
      ).resolves.toBe("staff_plus_domain_mismatch");
      await expect(listed(["a.example"])).resolves.toEqual(["a.example"]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).toBeNull();
    });

    /** @scenario "A second write on the same session is refused as ended" */
    it("refuses a second post on the same session as revoked", async () => {
      const w = world();
      const { session } = await liveChange({ w, agent: await w.enrol() });
      await w.app.changePlusAddressDomains({
        session,
        change: "allow",
        body: { domains: ["a.example"] },
      });

      await expect(
        codeOf(
          w.app.changePlusAddressDomains({
            session,
            change: "allow",
            body: { domains: ["a.example"] },
          }),
        ),
      ).resolves.toBe("staff_access_revoked");
      await expect(listed(["a.example"])).resolves.toEqual(["a.example"]);
    });

    /** @scenario "Only a plus-address session reaches the plus-address routes" */
    it("answers opsPlusDomain:manage only to a plus-address session, never a read or a lease", async () => {
      const w = world();
      const agent = await w.enrol();
      const plus = await liveChange({ w, agent });
      const read = await liveRead({ w, agent });
      const lease = await liveLease({ w, agent });
      const ask = (
        session: StaffAccessDoorSession,
        permission: "opsPlusDomain:manage" | "opsRead:view" | "opsBanDomain:create",
      ) =>
        w.app.staffAccessDoor.authorizePlatform?.({
          caller: { actor: null, scope: null, session } as never,
          permission,
        });

      expect(ask(plus.session, "opsPlusDomain:manage")).toEqual({ permitted: true });
      expect(ask(plus.session, "opsRead:view")).toEqual({ permitted: false });
      expect(ask(plus.session, "opsBanDomain:create")).toEqual({ permitted: false });
      expect(ask(read.session, "opsPlusDomain:manage")).toEqual({ permitted: false });
      expect(ask(lease.session, "opsPlusDomain:manage")).toEqual({ permitted: false });
      for (const session of [read.session, lease.session]) {
        await expect(
          codeOf(
            w.app.changePlusAddressDomains({
              session,
              change: "allow",
              body: { domains: ["a.example"] },
            }),
          ),
        ).resolves.toBe("not_found");
      }
      await expect(listed(["a.example"])).resolves.toEqual([]);
    });

    /** @scenario "A request naming a domain the change would refuse is refused before approval" */
    it.each([
      ["allow", "com", "plus_address_domain_bare_suffix"],
      ["allow", "gmail.com", "plus_address_domain_mail_provider"],
      ["allow", "under_score.example", "plus_address_domain_invalid"],
      ["allow", "listed.example", "plus_address_domain_duplicate"],
      ["remove", "never-listed.example", "plus_address_domain_not_found"],
    ] as const)("refuses to %s %s with %s and asks nobody", async (change, domain, code) => {
      const w = world();
      await allowInOps(["listed.example"]);
      const agent = await w.enrol();
      const fine = change === "allow" ? "fine.example" : "listed.example";

      await expect(
        codeOf(pendingChange({ w, agent, change, domains: [fine, domain] })),
      ).resolves.toBe(code);
      await expect(
        w.repositories.requests.countSince({ requesterId: agent.requester.id, since: w.state.at }),
      ).resolves.toBe(0);
    });

    /** @scenario "An approved agent reads the allowlist through an ops function" */
    it("answers the allowlist to a session approved for signup.plus_address_domains", async () => {
      const w = world();
      if ((await listed(["langwatch.ai"])).length === 0) await allowInOps(["langwatch.ai"]);
      await allowInOps(["plus-read.example"], "QA team");
      const seeded = await entryOf("langwatch.ai");
      const { session } = await liveRead({
        w,
        agent: await w.enrol(),
        functions: ["signup.plus_address_domains"],
      });

      const answer = await w.app.callFunction({
        session,
        name: "signup.plus_address_domains",
        input: {},
      });

      expect(answer.output).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            domain: "langwatch.ai",
            reason: seeded?.reason ?? null,
            allowedByUserId: seeded?.allowedBy?.userId ?? null,
            via: seeded?.via,
          }),
          expect.objectContaining({
            domain: "plus-read.example",
            reason: "QA team",
            allowedByUserId: PEDRO,
            via: "ops",
          }),
        ]),
      });
      expect(JSON.stringify(answer.output)).not.toContain("@langwatch.test");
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
      logger: createLogger("langwatch:staff-access:test:plus-address-domain"),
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
  await prisma.plusAddressDomain.deleteMany({
    where: { OR: [{ allowedById: owners }, { domain: { endsWith: ".example" } }] },
  });
}

describe.skipIf(!connection)("StaffAccessModule plus-address allowlist on Postgres", () => {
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
