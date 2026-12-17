/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { HandledError } from "@langwatch/handled-error";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { seedModelsSpend } from "../../../../repositories/__tests__/support/langwatch-models-spend.seed.ts";
import { MemoryGatewayLangWatchModelsSpendRepository } from "../../../../repositories/memory/memory.gateway-langwatch-models-spend.repository.ts";
import { MemoryGatewaySpendEventsRepository } from "../../../../repositories/memory/memory.gateway-spend-events.repository.ts";
import { GatewayLangWatchModelsSpendService } from "../gateway-langwatch-models-spend.service.ts";

class NotAMemberError extends HandledError {
  constructor() {
    super("member_not_found", "not a member", { httpStatus: 404 });
  }
}

const ORG = "org-1";
const ids = { projectA: "project-a", projectB: "project-b", foreignProject: "project-foreign" };
const window = { fromDay: "2026-09-14", toDay: "2026-09-17" };

function projectIdentity({ id, name, teamId }: { id: string; name: string; teamId: string }) {
  return {
    id,
    name,
    slug: id,
    teamId,
    organizationId: ORG,
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  };
}

const identities = [
  projectIdentity({ id: ids.projectA, name: "Alpha", teamId: "team-1" }),
  projectIdentity({ id: ids.projectB, name: "Beta", teamId: "team-2" }),
];

async function service({
  role,
  readable = [],
  projectIds = [ids.projectA, ids.projectB],
  isDisabled = false,
  isReleased = true,
}: {
  role: "ADMIN" | "MEMBER" | "NONE";
  readable?: string[];
  projectIds?: string[];
  isDisabled?: boolean;
  isReleased?: boolean;
}) {
  const spendEvents = MemoryGatewaySpendEventsRepository.create();
  await seedModelsSpend({
    spendEvents,
    ids,
    organizationId: ORG,
    foreignOrganizationId: "org-2",
  });
  const canBatchByIds = vi.fn(async () => ({
    teams: new Map<string, boolean>(),
    projects: new Map(readable.map((id) => [id, true])),
    organizationRole: null,
  }));
  const isEnabled = async (flag: string, scope: { kind: string; organizationId?: string }) =>
    isReleased && flag === "release_ui_models_enabled" && scope.organizationId === ORG;
  return {
    canBatchByIds,
    service: GatewayLangWatchModelsSpendService.create({
      repository: MemoryGatewayLangWatchModelsSpendRepository.create(spendEvents),
      projects: createApiFixture<ProjectApi>({
        listIdsByOrganization: async () => projectIds,
        listNamesByIds: async () => identities.filter(({ id }) => projectIds.includes(id)),
      }),
      authz: createApiFixture<AuthzApi>({ canBatchByIds }),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      organizations: createApiFixture<OrganizationApi>({
        getMember: async () => {
          if (role === "NONE") {
            throw new NotAMemberError();
          }
          return {
            userId: "user-1",
            organizationId: ORG,
            role,
            disabledAt: isDisabled ? nowInstant() : null,
            createdAt: nowInstant(),
            updatedAt: nowInstant(),
            user: { id: "user-1", name: null, email: null },
            teams: [],
          };
        },
      }),
    }),
  };
}

const read = (subject: GatewayLangWatchModelsSpendService) =>
  subject.read({ organizationId: ORG, userId: "user-1", ...window });

describe("GatewayLangWatchModelsSpendService", () => {
  describe("given an organization administrator", () => {
    /** @scenario An organization admin sees every project */
    it("reads every project without asking for a project grant", async () => {
      const { service: subject, canBatchByIds } = await service({ role: "ADMIN" });

      const usage = await read(subject);

      expect(canBatchByIds).not.toHaveBeenCalled();
      expect(usage).toMatchObject({ coverage: "organization", totalCalls: 54 });
      expect(usage.byProject.map((row) => row.name)).toEqual(["Beta", "Alpha"]);
    });
  });

  describe("given a member who may view usage of one project", () => {
    /** @scenario A member sees only the projects they may view usage of */
    it("reads only that project and says the coverage is the visible projects", async () => {
      const { service: subject } = await service({ role: "MEMBER", readable: [ids.projectA] });

      const usage = await read(subject);

      expect(usage).toMatchObject({ coverage: "visible_projects" });
      expect(usage.byProject.map((row) => row.projectId)).toEqual([ids.projectA]);
      expect(usage.totalCalls).toBe(51);
    });
  });

  describe("given an organization administrator whose membership is disabled", () => {
    /** @scenario A disabled administrator reads only the projects they hold a grant on */
    it("reads the projects they hold a grant on, not every project", async () => {
      const { service: subject, canBatchByIds } = await service({
        role: "ADMIN",
        isDisabled: true,
        readable: [ids.projectA],
      });

      const usage = await read(subject);

      expect(canBatchByIds).toHaveBeenCalled();
      expect(usage).toMatchObject({ coverage: "visible_projects" });
      expect(usage.byProject.map((row) => row.projectId)).toEqual([ids.projectA]);
    });

    /** @scenario A disabled administrator reads only the projects they hold a grant on */
    it("is refused when they hold no grant", async () => {
      const { service: subject } = await service({
        role: "ADMIN",
        isDisabled: true,
        readable: [],
      });

      await expect(read(subject)).rejects.toBeInstanceOf(PermissionDeniedError);
    });
  });

  describe("given a member who may view none of the projects", () => {
    /** @scenario A member with no readable project is refused */
    it("refuses with the permission error rather than an empty page", async () => {
      const { service: subject } = await service({ role: "MEMBER", readable: [] });

      await expect(read(subject)).rejects.toBeInstanceOf(PermissionDeniedError);
    });

    /** @scenario A member with no readable project is refused */
    it("refuses a person who is no member of the organization at all", async () => {
      const { service: subject } = await service({ role: "NONE", readable: [] });

      await expect(read(subject)).rejects.toBeInstanceOf(PermissionDeniedError);
    });
  });

  describe("given a person who is no member of an organization without projects", () => {
    /** @scenario A person outside the organization is refused whatever its projects */
    it("is refused rather than answered with an empty read", async () => {
      const { service: subject } = await service({ role: "NONE", projectIds: [] });

      await expect(read(subject)).rejects.toBeInstanceOf(PermissionDeniedError);
    });
  });

  describe("given a disabled seat in an organization without projects", () => {
    /** @scenario A disabled seat is refused in an organization without projects */
    it.each(["ADMIN", "MEMBER"] as const)(
      "refuses a disabled %s rather than an empty read",
      async (role) => {
        const { service: subject } = await service({ role, isDisabled: true, projectIds: [] });

        await expect(read(subject)).rejects.toBeInstanceOf(PermissionDeniedError);
      },
    );
  });

  describe("given the Models release flag is off for the organization", () => {
    /** @scenario With the release flag off the read answers not found */
    it.each([
      ["an administrator", { role: "ADMIN" as const }],
      ["a member who may view a project", { role: "MEMBER" as const, readable: [ids.projectA] }],
    ])("answers not found to %s", async (_, who) => {
      const { service: subject } = await service({ ...who, isReleased: false });

      await expect(read(subject)).rejects.toMatchObject({ code: "not_found" });
    });

    /** @scenario With the release flag off the read answers not found */
    it("tells a person with no access nothing: the permission refusal, flag on or off", async () => {
      for (const isReleased of [true, false]) {
        const { service: subject } = await service({
          role: "MEMBER",
          readable: [],
          isReleased,
        });

        await expect(read(subject)).rejects.toBeInstanceOf(PermissionDeniedError);
      }
    });
  });

  describe("given an organization without projects", () => {
    /** @scenario An organization without projects reads empty */
    it("answers an empty read for a member, not a refusal", async () => {
      const { service: subject } = await service({ role: "MEMBER", projectIds: [] });

      expect(await read(subject)).toMatchObject({
        totalUsd: "0",
        totalCalls: 0,
        byDay: [],
        byModel: [],
        byProject: [],
      });
    });
  });

  describe("given a window the contract would refuse", () => {
    /** @scenario The window is whole UTC days, in order, and at most 400 of them */
    it("refuses it before reading anything", async () => {
      const { service: subject } = await service({ role: "ADMIN" });

      await expect(
        subject.read({
          organizationId: ORG,
          userId: "u",
          fromDay: "2026-09-17",
          toDay: "2026-09-14",
        }),
      ).rejects.toMatchObject({ code: "validation_error" });
    });

    /** @scenario The window is whole UTC days, in order, and at most 400 of them */
    it("refuses a window of 401 days and reads one of 400", async () => {
      const { service: subject } = await service({ role: "ADMIN" });
      const window = (toDay: string) =>
        subject.read({ organizationId: ORG, userId: "u", fromDay: "2025-01-01", toDay });

      await expect(window("2026-02-05")).rejects.toMatchObject({ code: "validation_error" });
      await expect(window("2026-02-04")).resolves.toMatchObject({ totalCalls: expect.any(Number) });
    });
  });
});
