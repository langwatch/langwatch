/**
 * A team conversation's key asking for a page action, through the door, the dispatch and the page's
 * claim. @see specs/langy/langy-ui-actions.feature
 */
import { ConfirmationRequiredError } from "@langwatch/api";
import type { RestConfirmationGate, RestConfirmationRequest } from "@langwatch/api/rest";
import type { AuthzPermission, RestResolvedProjectCredential } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { LangyMemoryStore } from "../../../../repositories/memory/langy-memory.store.ts";
import { LangyDeleteConfirmationMemoryRepository } from "../../../../repositories/memory/memory.langy-delete-confirmation.repository.ts";
import { LangyTurnHandoffMemoryRepository } from "../../../../repositories/memory/memory.langy-live-turn.repository.ts";
import { MemoryLangyUiActionRepository } from "../../../../repositories/memory/memory.langy-ui-action.repository.ts";
import { LangyRestCallerService } from "../../../../services/langy-rest-caller.service.ts";
import { LangyTeamTurnMemberService } from "../langy-team-turn-member.service.ts";
import {
  type LangyUiActionBackend,
  LangyUiActionBackendService,
} from "../langy-ui-action-backend.service.ts";
import { LangyUiActionCatalogService } from "../langy-ui-action-catalog.service.ts";
import { LangyUiActionDoorService } from "../langy-ui-action-door.service.ts";
import { LangyUiActionPageService } from "../langy-ui-action-page.service.ts";
import { LangyUiActionService } from "../langy-ui-action.service.ts";

const PROJECT = {
  id: "project-1",
  name: "Demo",
  slug: "demo",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};
const CONVERSATION = "conversation-1";
const STARTER = "user-starter";
const SENDER = "user-sender";

const TEAM_KEY: RestResolvedProjectCredential = {
  type: "apiKey",
  apiKeyId: "team-key-1",
  userId: null,
  organizationId: PROJECT.organizationId,
  ingestSourceType: null,
  ingestionTemplateId: null,
  isLangyTeamKey: true,
  project: PROJECT,
};

const DUPLICATE = { kind: "workbench.duplicateTarget", payload: { targetId: "target-1" } };
const MONITOR_TEST = { kind: "monitor.test", payload: {} };
const READY_QUOTE = {
  status: "ready",
  key: "draft-1",
  name: "Apology check",
  cost: "It runs on 5 traces and costs about $0.02.",
};
const FILTER = { kind: "explorer.setFilter", payload: { query: "status:error" } };

type Published = Readonly<{ actionId: string; turnId: string }>;

/** A team conversation `STARTER` opened, whose running turn `SENDER` sent. */
async function teamConversation({
  runningTurnId = "turn-2",
  keyMay = true,
  memberMay = () => true,
  memberHasLangy = true,
  bound = { projectId: PROJECT.id, conversationId: CONVERSATION },
  onPublished = () => undefined,
}: {
  runningTurnId?: string | null;
  keyMay?: boolean;
  memberMay?: (asked: { userId: string; permission: AuthzPermission }) => boolean;
  memberHasLangy?: boolean;
  bound?: { projectId: string; conversationId: string } | null;
  onPublished?: (published: Published) => Promise<unknown> | undefined;
} = {}) {
  const store = LangyMemoryStore.create();
  const uiActions = MemoryLangyUiActionRepository.create(store);
  const bindings = LangyDeleteConfirmationMemoryRepository.create();
  // The key was made for the conversation's first turn, and later turns keep it.
  if (bound) {
    const binding = { ...bound, turnId: "turn-1" };
    await bindings.saveKeyBinding({ apiKeyId: "team-key-1", binding, ttlSeconds: 60 });
  }
  const handoffs = LangyTurnHandoffMemoryRepository.create(store);
  for (const [turnId, actorUserId] of [
    ["turn-1", STARTER],
    ["turn-2", SENDER],
  ] as const) {
    await handoffs.stash({
      projectId: PROJECT.id,
      conversationId: CONVERSATION,
      turnId,
      actorUserId,
      prompt: "filter the traces",
      system: "",
      runToken: `run-${turnId}`,
      credentials: {
        llmVirtualKey: "vk",
        langwatchEndpoint: "http://langwatch.test",
        gatewayBaseUrl: "http://gateway.test",
        organizationId: PROJECT.organizationId,
      },
    });
  }

  const running = { turnId: runningTurnId };
  const read: string[] = [];
  const published: Published[] = [];
  const saved: unknown[] = [];
  const questions: RestConfirmationRequest[] = [];
  const confirmations: RestConfirmationGate = {
    confirm: async (request) => {
      questions.push(request);
      const { resource, action } = request;
      throw new ConfirmationRequiredError({ message: "asked", resource, action });
    },
  };
  const page = LangyUiActionPageService.create({ uiActions });
  const catalog = LangyUiActionCatalogService.create();
  const projects = createApiFixture<ProjectApi>({ findIdentity: async () => PROJECT });
  const backend = createApiFixture<LangyUiActionBackend>({
    readState: async (args) => {
      saved.push(args);
      return { documentId: "experiment-1", version: 1, state: {} };
    },
  });
  const callers = LangyRestCallerService.create({
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flag) => flag !== "release_langy_enabled" || memberHasLangy,
    }),
    actors: { findById: async () => null },
    projects,
    teamTurns: LangyTeamTurnMemberService.create({
      bindings,
      handoffs,
      conversations: { findCurrentTurnId: async () => running.turnId },
    }),
  });
  const door = LangyUiActionDoorService.create({
    callers,
    catalog,
    releases: { findClosed: async () => [] },
    confirmations,
    authz: createApiFixture<AuthzApi>({
      hasApiKeyPermission: async () => keyMay,
      can: async ({ principal, permission }) =>
        principal.type === "user" && memberMay({ userId: principal.id, permission }),
    }),
    actions: LangyUiActionService.create({
      uiActions,
      conversations: {
        getById: async ({ userId }) => {
          read.push(userId);
          return { currentTurnId: running.turnId, origin: "interactive" };
        },
      },
      buffer: {
        appendUiAction: async ({ actionId, turnId }) => {
          published.push({ actionId, turnId });
          await onPublished({ actionId, turnId });
        },
      },
      actions: catalog,
      backendRunner: LangyUiActionBackendService.create({ backend, projects }).runner,
    }),
  });

  /** One member's tab answering a published action: whether it got the claim. */
  const tabOf =
    (userId: string, result: unknown = { userId }) =>
    async (actionId: string) => {
      const caller = { projectId: PROJECT.id, conversationId: CONVERSATION, userId, actionId };
      const { isClaimed } = await page.claim(caller);
      if (isClaimed) await page.complete({ ...caller, completion: { ok: true, result } });
      return isClaimed;
    };
  const actedFor: string[] = [];
  const dispatch = ({
    conversationId = CONVERSATION,
    ...action
  }: {
    kind: string;
    payload: unknown;
    conversationId?: string;
    experimentSlug?: string;
  }) =>
    door.dispatch({
      actor: null,
      projectId: PROJECT.id,
      credential: TEAM_KEY,
      raw: JSON.stringify({ conversationId, ...action }),
      onActingFor: ({ userId }) => actedFor.push(userId),
    });
  const list = () => door.list({ actor: null, projectId: PROJECT.id, credential: TEAM_KEY });
  return {
    dispatch,
    list,
    callers,
    tabOf,
    running,
    read,
    published,
    saved,
    questions,
    actedFor,
    uiActions,
  };
}

describe("given a team conversation one member started and another member's turn is running", () => {
  describe("when the turn asks for a page action", () => {
    /** @scenario "A team turn's action runs in its sender's own tab" */
    it("runs in the sender's tab, and never in the starter's", async () => {
      const claims: Record<string, boolean> = {};
      const team = await teamConversation({
        onPublished: async ({ actionId }) => {
          claims.starter = await team.tabOf(STARTER)(actionId);
          claims.sender = await team.tabOf(SENDER)(actionId);
        },
      });

      const dispatched = await team.dispatch(DUPLICATE);

      expect(claims).toEqual({ starter: false, sender: true });
      expect(dispatched).toMatchObject({
        dark: false,
        outcome: { executedVia: "browser", result: { userId: SENDER } },
      });
      expect(team.published.map(({ turnId }) => turnId)).toEqual(["turn-2"]);
      expect(team.read).toEqual([SENDER]);
      expect(team.actedFor).toEqual([SENDER]);
    });
  });

  describe("when the sender does not hold the action's permission and the key does", () => {
    /** @scenario "A team turn's action needs the sender's own permission" */
    it("refuses, whatever the starter holds, and publishes nothing", async () => {
      const team = await teamConversation({ memberMay: ({ userId }) => userId === STARTER });

      await expect(team.dispatch(DUPLICATE)).rejects.toMatchObject({
        code: "langy_ui_member_denied",
        httpStatus: 403,
      });
      expect(team.published).toEqual([]);
      expect(team.actedFor).toEqual([SENDER]);
    });
  });

  describe("when the sender lacks a permission the action names beside its first", () => {
    /** @scenario "A team turn's action needs every permission it names from its sender" */
    it("refuses by that permission and publishes nothing", async () => {
      const team = await teamConversation({
        memberMay: ({ permission }) => permission !== "traces:view",
      });

      await expect(team.dispatch(MONITOR_TEST)).rejects.toMatchObject({
        code: "langy_ui_member_denied",
        meta: { permission: "traces:view" },
      });
      expect(team.published).toEqual([]);
    });
  });

  describe("when the turn asks for an action that spends", () => {
    /** @scenario "A team turn's spending is quoted in its sender's own tab" */
    it("asks about the sender's quote and starts nothing before a yes", async () => {
      const claims: Record<string, boolean> = {};
      const team = await teamConversation({
        onPublished: async ({ actionId }) => {
          claims.starter = await team.tabOf(STARTER, READY_QUOTE)(actionId);
          claims.sender = await team.tabOf(SENDER, READY_QUOTE)(actionId);
        },
      });

      await expect(team.dispatch(MONITOR_TEST)).rejects.toMatchObject({
        code: "langy_confirmation_required",
      });

      expect(claims).toEqual({ starter: false, sender: true });
      expect(team.questions).toMatchObject([
        {
          apiKeyId: "team-key-1",
          ownerUserId: null,
          targets: [{ starts: { cost: READY_QUOTE.cost } }],
        },
      ]);
      expect(team.published).toHaveLength(1);
    });
  });

  describe("when the sender has no access to Langy", () => {
    /** @scenario "A sender refused for having no Langy access is still named in the audit log" */
    it("refuses, publishes nothing, and says who it acted for", async () => {
      const team = await teamConversation({ memberHasLangy: false });

      await expect(team.dispatch(DUPLICATE)).rejects.toMatchObject({
        code: "langy_api_key_no_langy_access",
      });
      expect(team.published).toEqual([]);
      expect(team.actedFor).toEqual([SENDER]);
    });
  });

  describe("when the key does not hold the action's permission and the sender does", () => {
    /** @scenario "A team turn's action needs the team key's permission" */
    it("refuses and publishes nothing", async () => {
      const team = await teamConversation({ keyMay: false });

      await expect(team.dispatch(DUPLICATE)).rejects.toMatchObject({
        code: "api_key_permission_denied",
      });
      expect(team.published).toEqual([]);
    });
  });

  describe("when the key names another conversation", () => {
    /** @scenario "A team key acts in its own conversation alone" */
    it("answers that the conversation does not exist", async () => {
      const team = await teamConversation();

      await expect(
        team.dispatch({ ...DUPLICATE, conversationId: "conversation-2" }),
      ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(team.published).toEqual([]);
    });
  });

  describe("when the key's conversation is not known in this project", () => {
    /** @scenario "A team key whose conversation is not known acts for no member" */
    it.each([
      { why: "bound to none", bound: null },
      {
        why: "bound in another project",
        bound: { projectId: "project-2", conversationId: CONVERSATION },
      },
    ])("refuses a key $why", async ({ bound }) => {
      const team = await teamConversation({ bound });

      await expect(team.dispatch(DUPLICATE)).rejects.toMatchObject({
        code: "langy_api_key_unowned",
      });
      await expect(team.list()).rejects.toMatchObject({ code: "langy_api_key_unowned" });
      expect(team.published).toEqual([]);
    });
  });

  describe("when no turn runs, or the running turn's sender is not known", () => {
    /** @scenario "A team key acts for no member while no turn runs" */
    it.each([null, "turn-unknown"])("refuses with the turn at %s", async (runningTurnId) => {
      const team = await teamConversation({ runningTurnId });

      await expect(team.dispatch(DUPLICATE)).rejects.toMatchObject({
        code: "langy_ui_turn_inactive",
      });
      expect(team.published).toEqual([]);
    });
  });

  describe("when another member's turn starts between the check and the publish", () => {
    /** @scenario "An action asked for in one member's turn never reaches the next sender's page" */
    it("refuses and publishes nothing", async () => {
      const team = await teamConversation({
        runningTurnId: "turn-1",
        memberMay: () => {
          team.running.turnId = "turn-2";
          return true;
        },
      });

      await expect(team.dispatch(DUPLICATE)).rejects.toMatchObject({
        code: "langy_ui_turn_inactive",
      });
      expect(team.published).toEqual([]);
    });
  });

  describe("when the sender has no page open", () => {
    /** @scenario "A team turn changes no saved document behind a closed page" */
    it("changes no saved document, and still answers a link", async () => {
      const team = await teamConversation();
      vi.spyOn(team.uiActions, "openResultWait").mockReturnValue({
        next: async () => ({ kind: "timeout" }),
        release: () => undefined,
      });

      await expect(
        team.dispatch({ ...DUPLICATE, experimentSlug: "my-experiment" }),
      ).rejects.toMatchObject({ code: "langy_ui_no_browser" });
      expect(team.saved).toEqual([]);
      await expect(team.dispatch(FILTER)).resolves.toMatchObject({
        outcome: {
          executedVia: "backend",
          result: { href: "/demo/traces#all-traces?q=status%3Aerror" },
        },
      });
    });
  });

  describe("when the key is used to start a conversation", () => {
    /** @scenario "A key no person owns still starts no turn" */
    it("is refused as unowned", async () => {
      const { callers } = await teamConversation();

      await expect(
        callers.getCaller({
          actor: null,
          projectId: PROJECT.id,
          credential: TEAM_KEY,
          surface: "turns",
        }),
      ).rejects.toMatchObject({ code: "langy_api_key_unowned" });
    });
  });
});

describe("given a key no person owns that is not a team conversation's", () => {
  describe("when it asks for a page action", () => {
    it("is refused as unowned", async () => {
      const { callers } = await teamConversation();
      const { isLangyTeamKey: _team, ...ownerless } = TEAM_KEY;

      await expect(
        callers.getCaller({
          actor: null,
          projectId: PROJECT.id,
          credential: ownerless,
          surface: "ui_actions",
        }),
      ).rejects.toMatchObject({ code: "langy_api_key_unowned" });
    });
  });
});
