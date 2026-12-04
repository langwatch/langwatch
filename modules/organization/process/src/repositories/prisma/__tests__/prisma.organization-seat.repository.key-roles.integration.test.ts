/**
 * Seat reads in an organisation holding tens of thousands of API key roles load only the roles
 * its members and invitations reference.
 * @vitest-environment node
 * @see modules/organization/specs/seat-peak.feature
 */
import {
  AUTHZ_GRANTS_EVENT_VERSION_LATEST,
  ROLE_DELETED_EVENT_TYPE,
} from "@langwatch/authz-contract";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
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
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { RecordSeatChangedCommandData } from "../../../eventing/seat-peak.events.ts";
import { buildSeatPeakPipeline } from "../../../eventing/seat-peak.pipeline.ts";
import { emptySeatPeak, foldSeatPeak } from "../../../rules/seat-peak.rules.ts";
import { SeatPeakCorrectionService } from "../../../services/seat-peak-correction.service.ts";
import { PrismaOrganizationSeatRepository } from "../prisma.organization-seat.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const KEY_ROLES = 40_000;
/** A key role carries the permissions of the key it was made for; ~600 bytes each. */
const KEY_ROLE_PERMISSIONS = Array.from({ length: 24 }, (_, i) => `resource${i}:manage`);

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

describe.skipIf(!DB_URL)("organization's seat reads beside 40,000 API key roles", () => {
  const suffix = nanoid(8);
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:seat-reads-key-roles"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;

  let organizationId = "";
  const userIds: string[] = [];
  let editorId = "";
  let viewerId = "";
  let inviteId = "";
  let keyRoleId = "";

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: "ACME", slug: `--test-org-key-roles-${suffix}` },
    });
    organizationId = organization.id;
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
    keyRoleId = (
      await prisma.customRole.create({
        data: {
          organizationId,
          name: `apikey:${suffix}-suspended`,
          kind: "system_api_key",
          permissions: KEY_ROLE_PERMISSIONS,
        },
      })
    ).id;
    for (let start = 0; start < KEY_ROLES; start += 5_000) {
      await prisma.customRole.createMany({
        data: Array.from({ length: 5_000 }, (_, i) => ({
          organizationId,
          name: `apikey:${suffix}-${start + i}`,
          kind: "system_api_key",
          permissions: KEY_ROLE_PERMISSIONS,
        })),
      });
    }
    const [admin, editor, viewer] = await Promise.all(
      ["admin", "editor", "viewer"].map((name) =>
        prisma.user.create({ data: { name, email: `${name}-${suffix}@example.com` } }),
      ),
    );
    userIds.push(admin!.id, editor!.id, viewer!.id);
    editorId = editor!.id;
    viewerId = viewer!.id;
    await prisma.organizationUser.createMany({
      data: [
        { userId: admin!.id, organizationId, role: OrganizationUserRole.ADMIN },
        { userId: editorId, organizationId, role: OrganizationUserRole.EXTERNAL },
        { userId: viewerId, organizationId, role: OrganizationUserRole.EXTERNAL },
      ],
    });
    await prisma.roleBinding.createMany({
      data: [
        [editorId, editorRole!.id],
        [viewerId, viewerRole!.id],
      ].map(([userId, customRoleId]) => ({
        organizationId,
        userId,
        role: TeamUserRole.CUSTOM,
        customRoleId,
        scopeType: RoleBindingScopeType.TEAM,
        scopeId: team.id,
      })),
    });
    const invite = await prisma.organizationInvite.create({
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
    inviteId = invite.id;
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

  /** The custom role rows one read loaded. */
  async function rowsReadBy(
    read: (seats: PrismaOrganizationSeatRepository) => Promise<unknown>,
  ): Promise<number> {
    const counting = countingRoleReads(prisma);
    await read(PrismaOrganizationSeatRepository.create(counting.client));
    return counting.rowsRead();
  }

  /** @scenario Seat reads load only the custom roles members and invitations reference */
  it("classifies every holder and loads only the three roles they reference", async () => {
    let holders: Awaited<ReturnType<PrismaOrganizationSeatRepository["findSeatHolders"]>> = [];
    const read = await rowsReadBy(async (seats) => {
      holders = await seats.findSeatHolders(organizationId);
    });

    expect(holders).toEqual(
      expect.arrayContaining([
        { holder: { kind: "member", userId: editorId }, seat: "full" },
        { holder: { kind: "member", userId: viewerId }, seat: "lite" },
        { holder: { kind: "invitation", inviteId, expiresAt: null }, seat: "full" },
      ]),
    );
    expect(read).toBeLessThanOrEqual(3);
  });

  /** @scenario Seat reads load only the custom roles members and invitations reference */
  it("counts the seats without loading the key roles", async () => {
    let counted:
      | Awaited<ReturnType<PrismaOrganizationSeatRepository["countMemberSeats"]>>
      | undefined;
    const read = await rowsReadBy(async (seats) => {
      counted = await seats.countMemberSeats(organizationId);
    });

    expect(counted).toMatchObject({ fullMembers: 3, liteMembers: 1 });
    expect(read).toBeLessThanOrEqual(3);
  });

  /** @scenario Seat reads load only the custom roles members and invitations reference */
  it("reads one member's and one invitation's seat from their own roles", async () => {
    let memberSeat: unknown;
    let invitationSeat: unknown;
    const read = await rowsReadBy(async (seats) => {
      memberSeat = await seats.findMemberSeat({ organizationId, userId: viewerId });
      invitationSeat = await seats.findInvitationSeat({ organizationId, inviteId });
    });

    expect({ memberSeat, invitationSeat }).toEqual({
      memberSeat: "LiteMember",
      invitationSeat: "FullMember",
    });
    expect(read).toBeLessThanOrEqual(2);
  });

  describe("when a suspension releases a key and deletes its role", () => {
    /** The worker's seatPeakRoleDeleted lane over the real seat reads, its fold opened empty. */
    function roleDeletedLane(seats: PrismaOrganizationSeatRepository) {
      const sent: RecordSeatChangedCommandData[] = [];
      const opened = foldSeatPeak({
        state: emptySeatPeak(),
        fact: {
          type: "seat_snapshot_taken",
          data: { tenantId: organizationId, organizationId, holders: [], occurredAt: 0 },
        },
      });
      const pipeline = buildSeatPeakPipeline({
        fold: async () => undefined,
        opener: { open: async () => undefined },
        sender: () => ({ send: async () => undefined }),
        retention: { deleteDispatchedBefore: async () => 0 },
        corrections: SeatPeakCorrectionService.create({
          seats,
          peaks: { getState: async () => opened },
          organizationIdsForMember: async () => [],
          changes: () => ({ send: async (change) => void sent.push(change) }),
        }),
      });
      const lanes = new Map<string, EventSubscriberDefinition>();
      const registry = createApiFixture<
        Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
      >({ registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber) });
      for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
      const lane = lanes.get("organization_seat_peak.seatPeakRoleDeleted");
      if (!lane) throw new Error("no seatPeakRoleDeleted lane mounted");
      return { lane, sent };
    }

    /** @scenario "Seat reads load only the custom roles members and invitations reference" */
    it("corrects the organization's seats reading only the three roles its people hold", async () => {
      const deleted: Event = {
        id: `evt-role-deleted-${suffix}`,
        aggregateId: keyRoleId,
        aggregateType: "authz_role",
        tenantId: createTenantId(organizationId),
        createdAt: Date.now(),
        occurredAt: Date.now(),
        type: ROLE_DELETED_EVENT_TYPE,
        version: AUTHZ_GRANTS_EVENT_VERSION_LATEST,
        data: { roleId: keyRoleId, actor: { type: "system", id: null } },
      };
      let sent: RecordSeatChangedCommandData[] = [];
      const read = await rowsReadBy(async (seats) => {
        const mounted = roleDeletedLane(seats);
        sent = mounted.sent;
        await mounted.lane.handle(deleted, { tenantId: organizationId, aggregateId: keyRoleId });
      });

      expect(sent.length).toBeGreaterThan(0);
      expect(read).toBeLessThanOrEqual(3);
    });
  });
});
