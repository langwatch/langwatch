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
import { LANGY_CHOICE_SELECTION_PART_TYPE, LangyNotEnabledError } from "@langwatch/langy-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { PresenceApi } from "@langwatch/presence-contract";
import { memorySessionState } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { lapsingTurnAccess } from "../../../../__tests__/support/langy-lapsing-turn-access.ts";
import { memoryWithConversations } from "../../../../__tests__/support/langy-stored-conversations.ts";
import { conversationDetail } from "../../../../__tests__/support/langy-turn-deps.ts";
import type { LangyConversationCommands } from "../../../../eventing/langy-conversation.commands.ts";
import { LangyDeleteConfirmationMemoryRepository } from "../../../../repositories/memory/memory.langy-delete-confirmation.repository.ts";
import { LangyTeamAccessService } from "../../../../services/langy-team-access.service.ts";
import { LangyTeamReadGateService } from "../../../../services/langy-team-read-gate.service.ts";
import type { LangyService } from "../../../../services/langy.service.ts";
import { LangyConversationService } from "../../../conversation/services/langy-conversation.service.ts";
import { deleteConfirmationFixture } from "../../../delete-confirmation/services/__tests__/delete-confirmation.fixture.ts";
import { LangyPanelAccessService } from "../langy-panel-access.service.ts";
import {
  LangyPanelConversationService,
  type LangyPanelConversationMembers,
} from "../langy-panel-conversation.service.ts";

const PROJECT_ID = "project_1";
const ORGANIZATION_ID = "org_1";
const MEMBER = { userId: "member_1", name: "Ada", email: null };
const TEAMMATE = "member_2";
/** Who started the team conversation the card clicks happen in. */
const STARTER = "starter_1";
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

/**
 * The real team-access service over in-memory authz, project and release answers.
 * `leavesAfterFirstAsk` names a person whose permissions are gone from their second ask on.
 */
function teamAccess({
  released = true,
  kind = "application",
  isPersonal = false,
  leavesAfterFirstAsk,
}: {
  released?: boolean;
  kind?: string;
  isPersonal?: boolean;
  leavesAfterFirstAsk?: string;
} = {}): LangyTeamAccessService {
  let leaverAsks = 0;
  const heldBy = (userId: string): AuthzPermission[] => {
    if (userId !== leavesAfterFirstAsk) return HELD.get(userId) ?? [];
    leaverAsks += 1;
    return leaverAsks === 1 ? (HELD.get(userId) ?? []) : [];
  };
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
        principal.type === "user" ? heldBy(principal.id) : [],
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
    turnAccess: createApiFixture<LangyPanelConversationMembers["turnAccess"]>(),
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
  const gate = LangyTeamReadGateService.create({
    projects: { getOrganizationId: async () => ORGANIZATION_ID },
    team,
  });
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
    teamGate: gate,
  });
  return panel({
    teamAccess: team,
    langy: createApiFixture<LangyPanelConversationMembers["langy"]>({
      findRecentTeamConversationIds: (input) => conversations.findRecentTeamConversationIds(input),
    }),
  });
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

    // ADR-232 decision 6: one call decides membership once, so a second ask cannot disagree.
    it("answers one decision per call, even when membership changes between asks", async () => {
      const service = await panelWithConversations({
        team: teamAccess({ leavesAfterFirstAsk: MEMBER.userId }),
      });

      const access = await service.getTeamAccess({ caller: MEMBER, projectId: PROJECT_ID });

      expect(access).toMatchObject({
        canTeam: true,
        latestTeamConversationId: "conv_team_latest",
      });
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

/**
 * A confirmation card Langy raised in a team conversation on a turn `turnStartedBy` sent, a click
 * on its Yes arriving as someone's next message, and a clock the card and turn access share.
 */
async function teamCardClick({ turnStartedBy = TEAMMATE }: { turnStartedBy?: string } = {}) {
  let at = 1_760_000_000_000;
  const clock = () => at;
  const card = deleteConfirmationFixture({
    store: memorySessionState({ now: clock }),
    confirmations: LangyDeleteConfirmationMemoryRepository.create({ now: clock }),
    projectId: PROJECT_ID,
    now: clock,
  });
  await card.bindKey("turn1", "turn_1");
  await card.deleteEvaluator("ev_toxicity");
  const { waitId } = await card.cardFor("ev_toxicity");
  const turnAccess = lapsingTurnAccess({ now: clock });
  await turnAccess.grant({
    projectId: PROJECT_ID,
    conversationId: card.conversationId,
    turnId: "turn_1",
    userId: turnStartedBy,
  });
  const service = panel({
    langy: createApiFixture<LangyPanelConversationMembers["langy"]>({
      findByIdVisible: async ({ userId }) =>
        conversationDetail({
          id: card.conversationId,
          isOwn: userId === STARTER,
          visibility: "team",
        }),
      startConversationTurn: async () => ({
        conversationId: card.conversationId,
        turnId: "turn_2",
      }),
    }),
    confirmations: card.gate,
    turnAccess,
  });
  const clickYesAs = (userId: string) =>
    service.continueConversationTurn({
      caller: { userId, name: userId, email: null },
      projectId: PROJECT_ID,
      conversationId: card.conversationId,
      idempotencyKey: "send-0002",
      messages: [
        {
          role: "user",
          parts: [
            {
              type: LANGY_CHOICE_SELECTION_PART_TYPE,
              blockId: `question:${waitId}:0`,
              optionIds: ["opt-1"],
            },
            { type: "text", text: "Chose: Yes, delete" },
          ],
        },
      ],
    });
  const waitMinutes = (minutes: number) => {
    at += minutes * 60_000;
  };
  return { card, clickYesAs, waitMinutes };
}

describe("LangyPanelConversationService.continueConversationTurn", () => {
  describe("given a confirmation card on a turn a teammate started in a team conversation", () => {
    describe("when that teammate's click arrives as their next message", () => {
      /** @scenario "A team member's click on a card of a turn they started counts" */
      it("counts the click, so Langy's delete runs", async () => {
        const { card, clickYesAs } = await teamCardClick();

        await clickYesAs(TEAMMATE);

        expect((await card.deleteEvaluator("ev_toxicity")).status).toBe(200);
      });
    });

    describe("when that teammate's click arrives fourteen minutes after they sent the turn", () => {
      /** @scenario "A team member's click on a card of a turn they started still counts after fourteen minutes" */
      it("still counts the click, so Langy's delete runs", async () => {
        const { card, clickYesAs, waitMinutes } = await teamCardClick();

        // Past the stream's five minutes, before the card's record lapses at fifteen.
        waitMinutes(14);
        await clickYesAs(TEAMMATE);

        expect((await card.deleteEvaluator("ev_toxicity")).status).toBe(200);
      });
    });

    describe("when the conversation's starter clicks", () => {
      /** @scenario "The starter's click on a card of a teammate's turn counts nothing" */
      it("counts nothing, so the delete is still refused", async () => {
        const { card, clickYesAs } = await teamCardClick();

        await clickYesAs(STARTER);

        expect(await card.deleteEvaluator("ev_toxicity")).toMatchObject({
          status: 409,
          body: { code: "langy_confirmation_required" },
        });
      });
    });

    describe("when a team member who did not start that turn clicks", () => {
      /** @scenario "A team member's click on a card of a turn they started counts" */
      it("counts nothing, so the delete is still refused", async () => {
        const { card, clickYesAs } = await teamCardClick();

        await clickYesAs(MEMBER.userId);

        expect(await card.deleteEvaluator("ev_toxicity")).toMatchObject({
          status: 409,
          body: { code: "langy_confirmation_required" },
        });
      });
    });
  });

  describe("given a card on a turn the starter sent in their team conversation", () => {
    describe("when the starter's click arrives as their next message", () => {
      /** @scenario "The starter's click on a card of a teammate's turn counts nothing" */
      it("counts the click, so Langy's delete runs", async () => {
        const { card, clickYesAs } = await teamCardClick({ turnStartedBy: STARTER });

        await clickYesAs(STARTER);

        expect((await card.deleteEvaluator("ev_toxicity")).status).toBe(200);
      });
    });
  });
});
