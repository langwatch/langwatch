/**
 * The panel's `teamAccess` read and the team-or-private ask on a new conversation (ADR-232).
 * @vitest-environment node
 * @see modules/langy/specs/langy-panel-trpc.feature
 */
import type { AuthzPermission } from "@langwatch/authorization";
import {
  builtinRolePermissions,
  type AuthzAccessBinding,
  type AuthzApi,
  type BuiltinRoleKey,
} from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { LangyNotEnabledError } from "@langwatch/langy-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { memoryWithConversations } from "../../../../__tests__/support/langy-stored-conversations.ts";
import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import { LangyTeamAccessService } from "../../../../services/langy-team-access.service.ts";
import { LangyTeamReadGateService } from "../../../../services/langy-team-read-gate.service.ts";
import type { LangyService } from "../../../../services/langy.service.ts";
import { LangyConversationService } from "../../../conversation/services/langy-conversation.service.ts";
import { LangyPanelAccessService } from "../langy-panel-access.service.ts";
import {
  LangyPanelConversationService,
  type LangyPanelConversationMembers,
} from "../langy-panel-conversation.service.ts";

const PROJECT_ID = "project_1";
const ORGANIZATION_ID = "org_1";
const MEMBER = { userId: "member_1", name: "Ada", email: null };
const TEAMMATE = "member_2";
const LITE = { userId: "lite_1", name: "Lin", email: null };
const VIEWER = { userId: "viewer_1", name: "Vic", email: null };

function roleHolding(role: BuiltinRoleKey): AuthzPermission[] {
  return [...builtinRolePermissions(role)] as AuthzPermission[];
}

/** Who holds what at the project; each person has a role binding of their own. */
const HELD = new Map<string, AuthzPermission[]>([
  [MEMBER.userId, roleHolding("member")],
  [TEAMMATE, roleHolding("admin")],
  [LITE.userId, roleHolding("lite-member")],
  [VIEWER.userId, roleHolding("viewer")],
]);

function binding(userId: string): AuthzAccessBinding {
  return {
    id: `binding-${userId}`,
    organizationId: ORGANIZATION_ID,
    userId,
    groupId: null,
    apiKeyId: null,
    role: "MEMBER",
    customRoleId: null,
    scopeType: "PROJECT",
    scopeId: PROJECT_ID,
    createdAt: new Date(0),
    user: { id: userId, name: userId, email: null, image: `https://faces.test/${userId}.png` },
    group: null,
    apiKey: null,
    customRole: null,
  };
}

function face(userId: string) {
  return { userId, name: userId, image: `https://faces.test/${userId}.png` };
}

/** The real team-access service over in-memory authz, project and release answers. */
function teamAccess({
  released = true,
  kind = "application",
  isPersonal = false,
}: {
  released?: boolean;
  kind?: string;
  isPersonal?: boolean;
} = {}): LangyTeamAccessService {
  return LangyTeamAccessService.create({
    authz: createApiFixture<AuthzApi>({
      getScope: async () => ({
        type: "project",
        id: PROJECT_ID,
        teamId: "team_1",
        organizationId: ORGANIZATION_ID,
        kind,
      }),
      effectivePermissions: async ({ principal }) =>
        principal.type === "user" ? (HELD.get(principal.id) ?? []) : [],
      listOrganizationBindings: async () => [...HELD.keys()].map(binding),
    }),
    projects: createApiFixture<Pick<ProjectApi, "findIdentity">>({
      findIdentity: async (id) => ({
        id,
        name: "Shop",
        slug: "shop",
        teamId: "team_1",
        organizationId: ORGANIZATION_ID,
        isPersonal,
        ownerUserId: null,
        kind,
      }),
    }),
    organizations: createApiFixture<Pick<OrganizationApi, "getGroupWithScopeNames">>(),
    teamRelease: { isTeamReleased: async () => released },
    users: createApiFixture<Pick<UserApi, "findById">>({
      findById: async ({ id }) => ({ id, email: `${id}@shop.test` }) as UserProfile,
    }),
  });
}

function panel({
  langyEnabled = true,
  ...members
}: Partial<LangyPanelConversationMembers> & { langyEnabled?: boolean } = {}) {
  return LangyPanelConversationService.create({
    access: LangyPanelAccessService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => langyEnabled }),
      projects: createApiFixture<ProjectApi>({ getOrganizationId: async () => ORGANIZATION_ID }),
      authz: createApiFixture<AuthzApi>({ isDemoProject: () => false }),
    }),
    langy: createApiFixture<LangyPanelConversationMembers["langy"]>(),
    turnBounds: { assertTurnWithinBounds: async () => undefined },
    rateLimits: { check: async () => ({ allowed: true }) },
    presence: createApiFixture<PresenceApi>(),
    uiActions: createApiFixture<LangyPanelConversationMembers["uiActions"]>(),
    ...members,
  });
}

const NO_TEAM = {
  canTeam: false,
  members: [],
  membersTruncated: false,
  latestTeamConversationId: null,
};

/**
 * The panel over the real conversation reads on the memory tier, holding the project's team
 * conversations: the newest by activity is not the newest started, and the most active is archived.
 */
async function panelWithConversations({ team }: { team: LangyTeamAccessService }) {
  const decisions = { roster: 0, gate: 0 };
  const countedTeam = Object.create(team) as LangyTeamAccessService;
  countedTeam.resolvePanelAccess = async (input) => {
    decisions.roster += 1;
    return team.resolvePanelAccess(input);
  };
  const gate = LangyTeamReadGateService.create({
    projects: { getOrganizationId: async () => ORGANIZATION_ID },
    team,
  });
  const countedGate = Object.create(gate) as LangyTeamReadGateService;
  countedGate.ask = async (input) => {
    decisions.gate += 1;
    return gate.ask(input);
  };
  const repositories = await memoryWithConversations({
    projectId: PROJECT_ID,
    conversations: [
      { ConversationId: "conv_team_old", UserId: TEAMMATE, Visibility: "team", LastActivityAt: 10 },
      {
        ConversationId: "conv_team_latest",
        UserId: TEAMMATE,
        Visibility: "team",
        LastActivityAt: 50,
        CreatedAt: 500,
      },
      {
        ConversationId: "conv_team_archived",
        UserId: TEAMMATE,
        Visibility: "team",
        LastActivityAt: 99,
        ArchivedAt: 100,
      },
      { ConversationId: "conv_private", UserId: MEMBER.userId, LastActivityAt: 200 },
    ],
  });
  const conversations = LangyConversationService.create({
    repository: repositories.conversations,
    commands: createApiFixture<LangyConversationCommands>(),
    teamGate: countedGate,
  });
  const service = panel({
    teamAccess: countedTeam,
    langy: createApiFixture<LangyPanelConversationMembers["langy"]>({
      findRecentTeamConversationIds: (input) => conversations.findRecentTeamConversationIds(input),
    }),
  });
  return Object.assign(service, { decisions });
}

describe("LangyPanelConversationService.getTeamAccess", () => {
  describe("given team Langy is released for the project", () => {
    /** @scenario "A team member reads their project's team" */
    it("answers a team member yes, with every member's face", async () => {
      const service = await panelWithConversations({ team: teamAccess() });

      await expect(
        service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID }),
      ).resolves.toEqual({
        canTeam: true,
        members: [face(MEMBER.userId), face(TEAMMATE)],
        membersTruncated: false,
        latestTeamConversationId: "conv_team_latest",
      });
    });

    it("decides the team once per call: the roster, and no second ask of the gate", async () => {
      const service = await panelWithConversations({ team: teamAccess() });

      const access = await service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID });

      expect(access.latestTeamConversationId).toBe("conv_team_latest");
      expect(service.decisions).toEqual({ roster: 1, gate: 0 });
    });

    it("names no conversation to a person off the team", async () => {
      const service = await panelWithConversations({ team: teamAccess() });

      await expect(
        service.getTeamAccess({ caller: VIEWER, projectId: PROJECT_ID }),
      ).resolves.toEqual(NO_TEAM);
    });

    /** @scenario "A person off the team reads no team" */
    it("answers a viewer no, naming nobody", async () => {
      const service = panel({ teamAccess: teamAccess() });

      await expect(
        service.getTeamAccess({ caller: VIEWER, projectId: PROJECT_ID }),
      ).resolves.toEqual(NO_TEAM);
    });

    /** @scenario "A person off the team reads no team" */
    it("answers a lite member no, naming nobody", async () => {
      const service = panel({ teamAccess: teamAccess() });

      await expect(service.getTeamAccess({ caller: LITE, projectId: PROJECT_ID })).resolves.toEqual(
        NO_TEAM,
      );
    });
  });

  describe("given a project that can have no team", () => {
    /** @scenario "No one reads a team while team Langy is not released" */
    /** @scenario "Without the release flag, Langy works as today" */
    it("answers a team member no while team Langy is not released", async () => {
      const service = panel({ teamAccess: teamAccess({ released: false }) });

      await expect(
        service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID }),
      ).resolves.toEqual(NO_TEAM);
    });

    /** @scenario "No one reads a team in a personal or aggregate project" */
    it("answers no in a personal project", async () => {
      const service = panel({ teamAccess: teamAccess({ isPersonal: true }) });

      await expect(
        service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID }),
      ).resolves.toEqual(NO_TEAM);
    });

    /** @scenario "No one reads a team in a personal or aggregate project" */
    it("answers no in an aggregate project rather than refusing", async () => {
      const service = panel({ teamAccess: teamAccess({ kind: "aggregate" }) });

      await expect(
        service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID }),
      ).resolves.toEqual(NO_TEAM);
    });
  });

  describe("given the panel gate refuses the caller", () => {
    it("refuses the read rather than answering no team", async () => {
      const service = panel({ langyEnabled: false, teamAccess: teamAccess() });

      await expect(
        service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID }),
      ).rejects.toBeInstanceOf(LangyNotEnabledError);
    });
  });
});

describe("LangyPanelConversationService.createConversationTurn", () => {
  /** @scenario "A new conversation asks for team or private" */
  it("asks the turn for the kind of conversation the person picked", async () => {
    const started: Parameters<LangyService["startConversationTurn"]>[0][] = [];
    const service = panel({
      langy: createApiFixture<LangyPanelConversationMembers["langy"]>({
        startConversationTurn: async (input) => {
          started.push(input);
          return { conversationId: "conversation_1", turnId: "turn_1" };
        },
      }),
    });

    await service.createConversationTurn({
      caller: MEMBER,
      projectId: PROJECT_ID,
      idempotencyKey: "send-0001",
      messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      visibility: "team",
    });

    expect(started.map(({ visibility }) => visibility)).toEqual(["team"]);
  });
});
