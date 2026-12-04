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

import { buildSeatPeakPipeline } from "../../../eventing/seat-peak.pipeline.ts";
import {
  makeInviteDeps,
  makePlanProvider,
} from "../../../features/invite/services/__tests__/support/invite-fakes.ts";
import { InviteSeatCensusService } from "../../../features/invite/services/invite-seat-census.service.ts";
import { InviteService } from "../../../features/invite/services/invite.service.ts";
import { foldSeatPeak } from "../../../rules/seat-peak.rules.ts";
import { SeatPeakCorrectionService } from "../../../services/seat-peak-correction.service.ts";
import { MemoryOrganizationSeatPeakRepository } from "../../memory/memory.organization-seat-peak.repository.ts";
import { PrismaOrganizationInviteRepository } from "../prisma.organization-invite.repository.ts";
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
  let editorRoleId = "";
  let viewerRoleId = "";
  let otherOrganizationId = "";
  let otherRoleId = "";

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
    editorRoleId = editorRole!.id;
    viewerRoleId = viewerRole!.id;
    otherOrganizationId = (
      await prisma.organization.create({
        data: { name: "Other", slug: `--test-org-key-roles-other-${suffix}` },
      })
    ).id;
    otherRoleId = (
      await prisma.customRole.create({
        data: {
          organizationId: otherOrganizationId,
          name: `role-other-${suffix}`,
          permissions: ["traces:manage"],
        },
      })
    ).id;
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
        ["customRole", { organizationId: { in: [organizationId, otherOrganizationId] } }],
        ["team", { organizationId }],
        ["organizationUser", { organizationId }],
        ["organization", { id: { in: [organizationId, otherOrganizationId] } }],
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
    /** The worker's seatPeakRoleDeleted lane over the real seat reads and the memory peak twin. */
    async function roleDeletedLane(seats: PrismaOrganizationSeatRepository) {
      const peaks = MemoryOrganizationSeatPeakRepository.create();
      const slice = { organizationId, holders: "seated" as const, dueBefore: 0 };
      await peaks.update(slice, (state) =>
        foldSeatPeak({
          state,
          fact: {
            type: "seat_snapshot_taken",
            data: { tenantId: organizationId, organizationId, holders: [], occurredAt: 0 },
          },
        }),
      );
      const pipeline = buildSeatPeakPipeline({
        fold: async () => undefined,
        opener: { open: async () => undefined },
        sender: () => ({ send: async () => undefined }),
        retention: { deleteDispatchedBefore: async () => 0 },
        corrections: SeatPeakCorrectionService.create({
          seats,
          peaks,
          organizationIdsForMember: async () => [],
          changes: () => ({
            send: (change) =>
              peaks.update(slice, (state) =>
                foldSeatPeak({ state, fact: { type: "seat_changed", data: change } }),
              ),
          }),
        }),
      });
      const lanes = new Map<string, EventSubscriberDefinition>();
      const registry = createApiFixture<
        Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
      >({ registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber) });
      for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
      const lane = lanes.get("organization_seat_peak.seatPeakRoleDeleted");
      if (!lane) throw new Error("no seatPeakRoleDeleted lane mounted");
      return { lane, counts: async () => (await peaks.getState(slice)).counts };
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
      let counts: unknown;
      const read = await rowsReadBy(async (seats) => {
        const mounted = await roleDeletedLane(seats);
        await mounted.lane.handle(deleted, { tenantId: organizationId, aggregateId: keyRoleId });
        counts = await mounted.counts();
      });

      expect(counts).toEqual({ full: 3, lite: 1, developer: 0 });
      expect(read).toBeLessThanOrEqual(3);
    });
  });

  describe("when invite creation asks for the roles its invitations name", () => {
    /** @scenario "Seat reads load only the custom roles members and invitations reference" */
    it("answers only the named roles of that organization, and reads none for no names", async () => {
      const counting = countingRoleReads(prisma);
      const invites = PrismaOrganizationInviteRepository.create({ database: counting.client });

      const named = await invites.findCustomRolePermissions({
        organizationId,
        customRoleIds: [editorRoleId, otherRoleId],
      });
      const none = await invites.findCustomRolePermissions({ organizationId, customRoleIds: [] });

      expect(named).toEqual([{ id: editorRoleId, permissions: ["traces:manage"] }]);
      expect(none).toEqual([]);
      expect(counting.rowsRead()).toBe(1);
    });
  });

  describe("when an administrator invites an external person while every full seat is in use", () => {
    /** Invite creation over the real seat census and its classification, the plan capped at 3. */
    function invitesAtTheFullSeatCap(client: PrismaClient): InviteService {
      return InviteService.create(
        makeInviteDeps({
          invites: PrismaOrganizationInviteRepository.create({ database: client }),
          seats: InviteSeatCensusService.create(PrismaOrganizationSeatRepository.create(client), {
            findHeldEmails: async () => [],
            takeBackHeldSeat: async () => false,
          }),
          plans: makePlanProvider({ maxMembers: 3, maxMembersLite: 5 }),
        }),
      );
    }

    /** @scenario "Seat reads load only the custom roles members and invitations reference" */
    it("refuses a role that edits, reading only the roles people and the invitation hold", async () => {
      const counting = countingRoleReads(prisma);

      await expect(
        invitesAtTheFullSeatCap(counting.client).checkLicenseLimits({
          organizationId,
          newInvites: [
            { role: OrganizationUserRole.EXTERNAL, teams: [{ customRoleId: editorRoleId }] },
          ],
        }),
      ).rejects.toMatchObject({ code: "member_seat_limit_reached" });
      expect(counting.rowsRead()).toBeLessThanOrEqual(7);
    });

    it("lets a view-only role through on a Lite seat", async () => {
      await expect(
        invitesAtTheFullSeatCap(prisma).checkLicenseLimits({
          organizationId,
          newInvites: [
            { role: OrganizationUserRole.EXTERNAL, teams: [{ customRoleId: viewerRoleId }] },
          ],
        }),
      ).resolves.toBeUndefined();
    });
  });
});
