// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * @vitest-environment node
 * Seat counts in an organisation holding tens of thousands of API key roles load only the roles
 * its members and invitations reference.
 * @see modules/organization/specs/seat-peak.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import {
  INVITE_STATUS,
  OrganizationUserRole,
  type PrismaClient,
  RoleBindingScopeType,
  TeamUserRole,
} from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaMemberSeatRepository } from "../prisma.member-seat.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const KEY_ROLES = 20_000;

/** The client, counting every custom role row a `findMany` loads through it. */
function countingRoleReads(prisma: PrismaClient): { client: PrismaClient; rowsRead: () => number } {
  let rows = 0;
  const customRole = new Proxy(prisma.customRole, {
    get: (delegate, property) =>
      property === "findMany"
        ? async (args: Parameters<typeof delegate.findMany>[0]) => {
            const found = await delegate.findMany(args);
            rows += found.length;
            return found;
          }
        : Reflect.get(delegate, property),
  });
  const client = new Proxy(prisma, {
    get: (target, property) =>
      property === "customRole" ? customRole : Reflect.get(target, property),
  });
  return { client, rowsRead: () => rows };
}

describe.skipIf(!DB_URL)("PrismaMemberSeatRepository beside 20,000 API key roles", () => {
  const suffix = randomUUID().slice(0, 8);
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:licensing:test:member-seat-key-roles"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  let organizationId = "";
  const userIds: string[] = [];

  beforeAll(async () => {
    organizationId = (
      await prisma.organization.create({
        data: { name: "ACME", slug: `--test-org-key-roles-${suffix}` },
      })
    ).id;
    const team = await prisma.team.create({
      data: { name: "Team", slug: `--test-team-key-roles-${suffix}`, organizationId },
    });
    const [editorRole, viewerRole, inviteRole] = await Promise.all(
      [["traces:manage"], ["traces:view"], ["datasets:manage"]].map((permissions, i) =>
        prisma.customRole.create({
          data: { organizationId, name: `role-${i}-${suffix}`, permissions },
        }),
      ),
    );
    await prisma.customRole.createMany({
      data: Array.from({ length: KEY_ROLES }, (_, i) => ({
        organizationId,
        name: `apikey:${suffix}-${i}`,
        kind: "system_api_key",
        permissions: ["traces:manage", "datasets:manage"],
      })),
    });
    for (const [label, role, customRoleId] of [
      ["admin", OrganizationUserRole.ADMIN, null],
      ["editor", OrganizationUserRole.EXTERNAL, editorRole!.id],
      ["viewer", OrganizationUserRole.EXTERNAL, viewerRole!.id],
    ] as const) {
      const user = await prisma.user.create({ data: { email: `${label}-${suffix}@example.com` } });
      userIds.push(user.id);
      await prisma.organizationUser.create({ data: { userId: user.id, organizationId, role } });
      if (customRoleId === null) continue;
      await prisma.roleBinding.create({
        data: {
          organizationId,
          userId: user.id,
          role: TeamUserRole.CUSTOM,
          customRoleId,
          scopeType: RoleBindingScopeType.TEAM,
          scopeId: team.id,
        },
      });
    }
    await prisma.organizationInvite.create({
      data: {
        organizationId,
        email: `invitee-${suffix}@example.com`,
        inviteCode: `invite-${suffix}`,
        expiration: null,
        status: INVITE_STATUS.PENDING,
        role: OrganizationUserRole.EXTERNAL,
        teamIds: team.id,
        teamAssignments: [
          { teamId: team.id, role: TeamUserRole.CUSTOM, customRoleId: inviteRole!.id },
        ],
      },
    });
  }, 120_000);

  afterAll(async () => {
    try {
      await cleanupTestRows(prisma, [
        ["roleBinding", { organizationId }],
        ["organizationInvite", { organizationId }],
        ["customRole", { organizationId }],
        ["team", { organizationId }],
        ["organizationUser", { organizationId }],
        ["organization", { id: organizationId }],
        ["user", { id: { in: userIds } }],
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });

  /** @scenario "Seat reads load only the custom roles members and invitations reference" */
  it("counts the admin, the editor and the invitation full, the viewer lite, reading three roles", async () => {
    const counting = countingRoleReads(prisma);
    const seats = await PrismaMemberSeatRepository.create(counting.client).countMemberSeats({
      organizationId,
    });

    expect(seats).toEqual({ fullMembers: 3, liteMembers: 1, developers: 0 });
    expect(counting.rowsRead()).toBeLessThanOrEqual(3);
  });
});
