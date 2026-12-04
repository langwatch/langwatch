/**
 * @vitest-environment node
 * @see specs/identity/join-before-create.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { OrganizationUserRole } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaJoinCandidateRepository } from "../prisma.join-request.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaJoinCandidateRepository.findCandidateOrganizations", () => {
  const namespace = `join-candidates-${nanoid(8)}`.toLowerCase();
  const domain = `${namespace}.test`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:identity:test:join-candidate-repository"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const repository = PrismaJoinCandidateRepository.create(prisma);

  const organizationIds: string[] = [];
  const userIds: string[] = [];
  const connectionIds: string[] = [];
  let ssoOwnerId = "";
  const legacyDomain = `legacy-${domain}`;
  const lapsedDomain = `lapsed-${domain}`;
  let legacyOwnerId = "";
  let lapsedOwnerId = "";

  beforeAll(async () => {
    for (const name of ["first", "second"]) {
      const organization = await prisma.organization.create({
        data: { name: `${name} org`, slug: `--test-${namespace}-${name}` },
      });
      const user = await prisma.user.create({
        data: { email: `${name}@${domain}`, name },
      });
      organizationIds.push(organization.id);
      userIds.push(user.id);
      await prisma.organizationUser.create({
        data: {
          userId: user.id,
          organizationId: organization.id,
          role: OrganizationUserRole.ADMIN,
        },
      });
      await prisma.identifier.create({
        data: {
          id: `ident-${nanoid(10)}`,
          userId: user.id,
          provider: "email",
          value: `${name}@${domain}`,
          domain,
          state: "VERIFIED",
          verifiedAt: new Date(),
          attachedAt: new Date(),
        },
      });
    }

    // The domain's identity-provider owner: a qualified ACTIVE connection and
    // no member holding an address on the domain.
    const owner = await prisma.organization.create({
      data: { name: "owner org", slug: `--test-${namespace}-owner` },
    });
    ssoOwnerId = owner.id;
    const connectionId = `ssoc_${nanoid(12)}`;
    connectionIds.push(connectionId);
    const now = new Date();
    await prisma.ssoConnection.create({
      data: {
        id: connectionId,
        organizationId: owner.id,
        type: "oidc",
        state: "ACTIVE",
        claimedDomains: [domain],
        approvedDomains: [domain],
        verifiedDomains: [domain],
        lapsedDomains: [],
        domainVerifications: [
          {
            domain,
            method: "dns-txt",
            actorId: "test-admin",
            tokenHash: "sha256:test",
            proofState: "VERIFIED",
            verifiedAtMs: now.getTime(),
            graceEndsAtMs: null,
            firstAbsentAtMs: null,
          },
        ],
        idpMetadata: {},
        arrivalPolicy: "request",
        source: "self-serve",
        occurredAt: now,
        lastEventId: `evt_${nanoid(8)}`,
        acceptedAt: now,
        projectionVersion: "test",
        createdAt: now,
        updatedAt: now,
      },
    });
  });

  beforeAll(async () => {
    // A legacy single sign-on company: the operator-set `ssoDomain`, no member on the domain.
    const legacy = await prisma.organization.create({
      data: { name: "legacy org", slug: `--test-${namespace}-legacy`, ssoDomain: legacyDomain },
    });
    legacyOwnerId = legacy.id;

    // An ACTIVE connection on the domain whose proof never qualified.
    const lapsed = await prisma.organization.create({
      data: { name: "lapsed org", slug: `--test-${namespace}-lapsed` },
    });
    lapsedOwnerId = lapsed.id;
    const connectionId = `ssoc_${nanoid(12)}`;
    connectionIds.push(connectionId);
    const now = new Date();
    await prisma.ssoConnection.create({
      data: {
        id: connectionId,
        organizationId: lapsed.id,
        type: "oidc",
        state: "ACTIVE",
        claimedDomains: [lapsedDomain],
        approvedDomains: [lapsedDomain],
        verifiedDomains: [lapsedDomain],
        lapsedDomains: [],
        domainVerifications: [],
        idpMetadata: {},
        arrivalPolicy: "request",
        source: "self-serve",
        occurredAt: now,
        lastEventId: `evt_${nanoid(8)}`,
        acceptedAt: now,
        projectionVersion: "test",
        createdAt: now,
        updatedAt: now,
      },
    });
  });

  afterAll(async () => {
    await prisma.ssoConnection.deleteMany({ where: { id: { in: connectionIds } } });
    const owners = [ssoOwnerId, legacyOwnerId, lapsedOwnerId].filter(Boolean);
    await prisma.organization.deleteMany({ where: { id: { in: owners } } });
    await prisma.identifier.deleteMany({ where: { userId: { in: userIds } } });
    for (const organizationId of organizationIds) {
      await prisma.organizationUser.deleteMany({ where: { organizationId } });
    }
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  describe("given verified colleagues on a domain across two organizations", () => {
    /** @scenario "A domain's candidate organizations are read across tenants through the guarded client" */
    it("finds both organizations through the org-tenancy guard", async () => {
      const candidates = await repository.findCandidateOrganizations({ domain });
      const colleagues = candidates.filter((candidate) => !candidate.connectionAdmitsDomain);
      expect(colleagues.map((candidate) => candidate.organizationId).toSorted()).toEqual(
        organizationIds.toSorted(),
      );
    });
  });

  describe("given an organization whose identity provider owns the domain", () => {
    /** @scenario The organization owning the domain's identity provider is found without colleagues on the domain */
    it("reads it with no colleague on the domain, marked as admitted by its connection", async () => {
      const candidates = await repository.findCandidateOrganizations({ domain });
      const owner = candidates.find((candidate) => candidate.organizationId === ssoOwnerId);

      expect(owner).toMatchObject({
        name: "owner org",
        connectionAdmitsDomain: true,
        verifiedMembersOnDomain: 0,
      });
    });
  });

  describe("given a legacy single sign-on organization on the domain", () => {
    /** @scenario The organization owning the domain's identity provider is found without colleagues on the domain */
    it("reads it with no colleague on the domain, marked as admitted by its connection", async () => {
      const candidates = await repository.findCandidateOrganizations({ domain: legacyDomain });

      expect(candidates).toEqual([
        expect.objectContaining({
          organizationId: legacyOwnerId,
          connectionAdmitsDomain: true,
          verifiedMembersOnDomain: 0,
        }),
      ]);
    });
  });

  describe("given an ACTIVE connection whose proof on the domain is not qualified", () => {
    /** @scenario An identity provider whose proof on the domain has not qualified owns nothing */
    it("reads the organization but does not mark it as admitted, so it is never named", async () => {
      const candidates = await repository.findCandidateOrganizations({ domain: lapsedDomain });

      expect(candidates).toEqual([
        expect.objectContaining({
          organizationId: lapsedOwnerId,
          connectionAdmitsDomain: false,
          verifiedMembersOnDomain: 0,
        }),
      ]);
    });
  });
});
