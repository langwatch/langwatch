/**
 * A lease's guard on the live api (ADR-219): the real user, organization, billing, entitlement
 * and account suspension modules decide every outcome over seeded Postgres rows. Only the passkey
 * ceremony is skipped: the approval columns are written directly.
 * @vitest-environment node
 * @see modules/staff-access/specs/staff-access-lease.feature
 */
import { createHash, randomBytes } from "node:crypto";

import {
  AUTHZ_ENGINE_MIGRATION_NAME,
  PLATFORM_OPERATOR_ROLE_ID,
  PLATFORM_TENANT_ID,
} from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  bootLiveApi,
  liveStoresConfigured,
  openLivePrisma,
  type LiveApi,
} from "./api-live.fixture.ts";

const FLAG = "ops_agent_access_enabled";
const REQUESTER_PREFIX = "lwsr_";
const AGENT_IP = "203.0.113.9";
const VERIFIER = "w".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const LEASE_FUNCTIONS = ["signups.recent", "signup.banned_domains", "users.find"];
const HOUR_MS = 60 * 60 * 1000;

const createdSchema = z.object({ requestId: z.string() });
const redeemedSchema = z.object({ opsToken: z.string() });
const outcomesSchema = z.object({
  outcomes: z.array(
    z.object({ userId: z.string(), outcome: z.string(), code: z.string().optional() }),
  ),
});
const bansSchema = z.object({
  banned: z.array(z.object({ domain: z.string() })),
  refused: z.array(z.object({ domain: z.string(), code: z.string() })),
});
const signupsSchema = z.object({
  output: z.object({
    items: z.array(z.object({ userId: z.string(), leaseRefusal: z.string().nullable() })),
    nextCursor: z.string().nullable(),
  }),
});

describe.skipIf(!liveStoresConfigured)("given an ops:lease on the live api", () => {
  let api: LiveApi;
  let prisma: PrismaClient;
  let closePrisma: () => Promise<void>;
  let oliviaId = "";
  let flagBefore: { enabled: boolean } | null = null;
  /** Set once this suite turned the flag on; teardown touches the flag only then. */
  let flagChanged = false;
  const ns = generate("test").toString().toLowerCase().slice(-12);
  const domainOf = (label: string) => `acme-${label}-${ns}.example`;
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const requestIds: string[] = [];
  const people: Record<string, string> = {};

  /** A person who signed up `hoursAgo` hours ago, in `organizationId` or one of their own. */
  async function signUp({
    key,
    email,
    hoursAgo = 0.5,
    organizationId,
  }: {
    key: string;
    email: string;
    hoursAgo?: number;
    organizationId?: string;
  }): Promise<{ userId: string; organizationId: string }> {
    const createdAt = new Date(Date.now() - hoursAgo * HOUR_MS);
    const user = await prisma.user.create({ data: { name: key, email, createdAt } });
    userIds.push(user.id);
    people[key] = user.id;
    let joined = organizationId;
    if (!joined) {
      const organization = await prisma.organization.create({
        data: { name: `ACME ${key}`, slug: `--test-org-lease-${key}-${ns}` },
      });
      organizationIds.push(organization.id);
      await prisma.systemMigrationTenantState.create({
        data: {
          migrationName: AUTHZ_ENGINE_MIGRATION_NAME,
          tenantId: organization.id,
          status: "finalized",
          occurredAt: new Date(),
        },
      });
      joined = organization.id;
    }
    await prisma.organizationUser.create({
      data: { userId: user.id, organizationId: joined, role: "ADMIN", createdAt },
    });
    return { userId: user.id, organizationId: joined };
  }

  async function call({ path, bearer, body }: { path: string; bearer: string; body?: unknown }) {
    const response = await api.fetch(path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "x-forwarded-for": AGENT_IP,
        "user-agent": "langwatch-cli",
        "content-type": "application/json",
      },
      body: JSON.stringify(body ?? {}),
    });
    const text = await response.text();
    return { status: response.status, text, json: text ? (JSON.parse(text) as unknown) : null };
  }

  /** Olivia's requester asks for a lease, her approval lands, and the agent redeems its token. */
  async function liveLease(): Promise<string> {
    const lookupId = randomBytes(12).toString("hex");
    const secret = randomBytes(32).toString("base64url");
    await prisma.staffAccessRequester.create({
      data: {
        id: `staffrequester_${generate("test").toString()}`,
        ownerUserId: oliviaId,
        name: "laptop agent",
        lookupId,
        hashedSecret: createHash("sha256").update(secret).digest("hex"),
        expiresAt: new Date(Date.now() + 90 * 24 * HOUR_MS),
      },
    });
    const requesterKey = `${REQUESTER_PREFIX}${lookupId}_${secret}`;
    const asked = await call({
      path: "/api/staff-access/requests",
      bearer: requesterKey,
      body: {
        scopes: ["ops:lease"],
        functions: LEASE_FUNCTIONS,
        leaseMinutes: 60,
        reason: "Review new sign-ups",
        codeChallenge: CHALLENGE,
        codeChallengeMethod: "S256",
        machine: "olivia-macbook",
      },
    });
    expect(asked.status, asked.text).toBe(200);
    const { requestId } = createdSchema.parse(asked.json);
    requestIds.push(requestId);
    await prisma.staffAccessRequest.update({
      where: { id: requestId },
      data: {
        status: "approved",
        approvedAt: new Date(),
        approvalCredentialId: "credential1",
        approvalSignature: "c2lnbmVk",
        signedHash: "approved-in-test",
      },
    });
    const redeemed = await call({
      path: `/api/staff-access/requests/${requestId}/redeem`,
      bearer: requesterKey,
      body: { codeVerifier: VERIFIER },
    });
    expect(redeemed.status, redeemed.text).toBe(200);
    return redeemedSchema.parse(redeemed.json).opsToken;
  }

  async function suspend({ token, keys }: { token: string; keys: string[] }) {
    const answer = await call({
      path: "/api/staff-access/ops/suspensions",
      bearer: token,
      body: { userIds: keys.map((key) => people[key]) },
    });
    expect(answer.status, answer.text).toBe(200);
    const byId = new Map(Object.entries(people).map(([key, id]) => [id, key]));
    return Object.fromEntries(
      outcomesSchema
        .parse(answer.json)
        .outcomes.map(({ userId, outcome, code }) => [byId.get(userId), code ?? outcome]),
    );
  }

  async function ban({ token, domains }: { token: string; domains: string[] }) {
    const answer = await call({
      path: "/api/staff-access/ops/banned-email-domains",
      bearer: token,
      body: { domains },
    });
    expect(answer.status, answer.text).toBe(200);
    return bansSchema.parse(answer.json);
  }

  beforeAll(async () => {
    ({ prisma, close: closePrisma } = openLivePrisma({ label: "staff-access-lease-live" }));
    const olivia = await prisma.user.create({
      data: { name: "Olivia", email: `olivia-lease-${ns}@example.com` },
    });
    oliviaId = olivia.id;
    await prisma.grant.create({
      data: {
        id: `grant-platform-lease-${ns}`,
        organizationId: PLATFORM_TENANT_ID,
        principalType: "USER",
        principalId: oliviaId,
        roleKey: PLATFORM_OPERATOR_ROLE_ID,
        source: "grants-service",
        scopeType: "PLATFORM",
        scopeId: PLATFORM_TENANT_ID,
        occurredAt: new Date(),
      },
    });
    flagBefore = await prisma.featureFlag.findUnique({
      where: { key: FLAG },
      select: { enabled: true },
    });
    await prisma.featureFlag.upsert({
      where: { key: FLAG },
      create: { key: FLAG, enabled: true },
      update: { enabled: true },
    });
    flagChanged = true;

    await signUp({ key: "sam", email: `sam@${domainOf("new")}` });
    const shared = await signUp({ key: "pat", email: `pat@${domainOf("shared")}` });
    await signUp({
      key: "quinn",
      email: `quinn@${domainOf("peer")}`,
      organizationId: shared.organizationId,
    });
    const paying = await signUp({ key: "pia", email: `pia@${domainOf("paying")}` });
    await prisma.subscription.create({
      data: { organizationId: paying.organizationId, plan: "PRO", status: "CANCELLED" },
    });
    await signUp({ key: "otto", email: `otto@${domainOf("old")}`, hoursAgo: 72 });
    await signUp({ key: "rita", email: `rita@${domainOf("est").toUpperCase()}`, hoursAgo: 72 });
    await signUp({ key: "sid", email: `sid@EU.${domainOf("est")}` });
    await signUp({ key: "una", email: `una@${domainOf("fresh")}` });

    // Cloud ops runs on a developer's own stack; SaaS billing decides the free plan.
    api = await bootLiveApi({
      environment: {
        NODE_ENV: "development",
        IS_SAAS: "true",
        STRIPE_SECRET_KEY: "sk_test_synthetic",
        STRIPE_WEBHOOK_SECRET: "whsec_synthetic",
      },
      withWorker: true,
    });
  }, 240_000);

  afterAll(async () => {
    await api?.close();
    if (!prisma) return;
    if (requestIds.length > 0) {
      await prisma.staffAccessEvent.deleteMany({ where: { requestId: { in: requestIds } } });
      await prisma.staffAccessRequest.deleteMany({ where: { id: { in: requestIds } } });
    }
    await prisma.bannedEmailDomain.deleteMany({
      where: { domain: { endsWith: `-${ns}.example` } },
    });
    if (oliviaId) {
      await prisma.staffAccessRequester.deleteMany({ where: { ownerUserId: oliviaId } });
      await prisma.grant.deleteMany({
        where: { organizationId: PLATFORM_TENANT_ID, principalId: oliviaId },
      });
    }
    if (flagChanged && flagBefore) {
      await prisma.featureFlag.update({ where: { key: FLAG }, data: flagBefore });
    } else if (flagChanged) {
      await prisma.featureFlag.deleteMany({ where: { key: FLAG } });
    }
    await prisma.accountSuspension.deleteMany({ where: { userId: { in: userIds } } });
    for (const organizationId of organizationIds) {
      await prisma.auditLog.deleteMany({ where: { organizationId } });
      await prisma.grant.deleteMany({ where: { organizationId } });
      await prisma.roleBinding.deleteMany({ where: { organizationId } });
      await prisma.subscription.deleteMany({ where: { organizationId } });
      await prisma.organizationUser.deleteMany({ where: { organizationId } });
      await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId: organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [...userIds, oliviaId].filter(Boolean) } } });
    await closePrisma();
  }, 120_000);

  /** @scenario "The agent reads recent sign-ups with what a lease may do to each" */
  it("lists the last hour's accounts with the code the real guard refuses each with", async () => {
    const token = await liveLease();
    const seen = new Map<string, string | null>();
    let cursor: string | null = null;
    do {
      const answer = await call({
        path: "/api/staff-access/functions/signups.recent",
        bearer: token,
        body: { input: { sinceHours: 1, limit: 50, ...(cursor ? { cursor } : {}) } },
      });
      expect(answer.status, answer.text).toBe(200);
      const { output } = signupsSchema.parse(answer.json);
      for (const item of output.items) seen.set(item.userId, item.leaseRefusal);
      cursor = output.nextCursor;
    } while (cursor);

    expect({
      una: seen.get(people.una ?? ""),
      pat: seen.get(people.pat ?? ""),
      pia: seen.get(people.pia ?? ""),
      sid: seen.get(people.sid ?? ""),
      otto: seen.has(people.otto ?? ""),
    }).toEqual({
      una: null,
      pat: "staff_lease_account_shared",
      pia: "staff_lease_account_paying",
      sid: "staff_lease_account_domain_in_use",
      otto: false,
    });
  });

  /** @scenario "A lease refuses an account in an organization with another member" */
  it("refuses Pat, whose organization has a second member", async () => {
    const token = await liveLease();

    expect(await suspend({ token, keys: ["pat"] })).toEqual({ pat: "staff_lease_account_shared" });
    expect(await prisma.accountSuspension.count({ where: { userId: people.pat } })).toBe(0);
  });

  /** @scenario "A lease refuses an account in an organization with any subscription" */
  it("refuses Pia, whose organization has a cancelled subscription", async () => {
    const token = await liveLease();

    expect(await suspend({ token, keys: ["pia"] })).toEqual({ pia: "staff_lease_account_paying" });
  });

  /** @scenario "A lease refuses an account older than 48 hours" */
  it("refuses Otto, who signed up 72 hours ago", async () => {
    const token = await liveLease();

    expect(await suspend({ token, keys: ["otto"] })).toEqual({
      otto: "staff_lease_account_not_recent",
    });
  });

  /** @scenario "The domain guard sees subdomains, Unicode names and busy domains" */
  it("refuses Sid on EU. and the subdomain's ban, Rita's upper-case address being on the parent", async () => {
    const token = await liveLease();

    const suspended = await suspend({ token, keys: ["sid"] });
    const bans = await ban({ token, domains: [`eu.${domainOf("est")}`] });

    expect(suspended).toEqual({ sid: "staff_lease_account_domain_in_use" });
    expect(bans).toEqual({
      banned: [],
      refused: [
        expect.objectContaining({
          domain: `eu.${domainOf("est")}`,
          code: "staff_lease_domain_established",
        }),
      ],
    });
  });

  /** @scenario "A lease refuses a domain an established account uses" */
  it("refuses a ban of Rita's domain, whose account is 72 hours old", async () => {
    const token = await liveLease();

    const bans = await ban({ token, domains: [domainOf("est")] });

    expect(bans).toEqual({
      banned: [],
      refused: [
        expect.objectContaining({
          domain: domainOf("est"),
          code: "staff_lease_domain_established",
        }),
      ],
    });
    expect(await prisma.bannedEmailDomain.count({ where: { domain: domainOf("est") } })).toBe(0);
  });

  /** @scenario "A lease suspends a domain's new accounts one by one, then bans the domain" */
  it("suspends Sam through the real suspension module, then bans Sam's domain", async () => {
    const token = await liveLease();

    const suspended = await suspend({ token, keys: ["sam"] });
    const bans = await ban({ token, domains: [domainOf("new")] });

    expect(suspended).toEqual({ sam: "suspended" });
    expect(bans).toEqual({
      banned: [expect.objectContaining({ domain: domainOf("new") })],
      refused: [],
    });
    const row = await prisma.bannedEmailDomain.findUnique({ where: { domain: domainOf("new") } });
    expect(row).toMatchObject({ via: "agent", bannedById: oliviaId });
  });
});
