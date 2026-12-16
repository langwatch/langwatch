import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { LangyConversationDetail } from "@langwatch/langy-contract";
import { memorySessionState } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { lapsingTurnAccess } from "../../../../__tests__/support/langy-lapsing-turn-access.ts";
import { MemoryLangyLocalWorkspaceChannel } from "../../../../channels/memory/memory.langy-local-workspace.channel.ts";
import type { LangyTurnHandoff } from "../../../../repositories/langy-live-turn.repository.ts";
import type { ConnectedWorkspace } from "../../../../repositories/langy-local-presence.repository.ts";
import { MemoryLangyRepositories } from "../../../../repositories/memory/memory.langy.repositories.ts";
import { LangyLocalPresenceRedisRepository } from "../../../../repositories/redis/redis.langy-local-presence.repository.ts";
import { LangyLocalUserWaitRedisRepository } from "../../../../repositories/redis/redis.langy-local-user-wait.repository.ts";
import type { StoredUserWait } from "../../../../rules/langy-local-user-wait-record.rules.ts";
import { LangyLocalControlRuntimeService } from "../../../local-control/services/langy-local-control-runtime.service.ts";
import { LocalSkipPolicyService } from "../../../local-control/services/langy-local-skip-policy.service.ts";
import { LangyPanelAccessService } from "../langy-panel-access.service.ts";
import {
  LangyPanelLocalService,
  type LangyPanelLocalMembers,
} from "../langy-panel-local.service.ts";

const caller = { userId: "teammate", name: "Grace", email: "grace@example.com" };
const projectId = "project_1";
const conversationId = "conv_1";

const sharedByAnother: LangyConversationDetail = {
  id: conversationId,
  title: "Owner's chat",
  isShared: true,
  isOwn: false,
  lastActivityAt: Temporal.Instant.fromEpochMilliseconds(0),
  messageCount: 2,
  status: "idle",
  currentTurnId: null,
  lastError: null,
  lastModel: null,
  eventCursor: null,
  origin: "interactive",
  visibility: "private",
  access: "open",
};

const connected: ConnectedWorkspace = {
  conversationId,
  projectId,
  userId: "owner",
  requestId: "request_1",
  instanceId: "instance_1",
  hostname: "owner-mbp",
  connectedAt: 1,
  lastSeenAt: 2,
  workspace: { root: "/home/owner/repo", name: "repo", os: "darwin" },
};

const owned: LangyConversationDetail = { ...sharedByAnother, isOwn: true, isShared: false };

/** A question card Langy raised in `conv_1`, on the turn `turn_1`. */
const card: StoredUserWait = {
  waitId: "wait_1",
  projectId,
  conversationId,
  turnId: "turn_1",
  kind: "question",
  state: "pending",
  createdAt: 0,
  expiresAt: 600_000,
  lastKeepaliveAt: 0,
};

function service({
  conversation = sharedByAnother,
  turnSender = null,
  waits,
  turnAccess,
}: {
  conversation?: LangyConversationDetail;
  /** Who sent `turn_1`, as the turn's sender record holds it. */
  turnSender?: string | null;
  /** The real cards, in place of one fixed `card`. */
  waits?: LangyPanelLocalMembers["runtime"]["waits"];
  /** The real sender record, in place of `turnSender`. */
  turnAccess?: LangyPanelLocalMembers["turnAccess"];
} = {}) {
  const touched = vi.fn();
  const requested = vi.fn(async () => {});
  const created = vi.fn(async () => ({
    id: "request_2",
    conversationId,
    conversationTitle: "Owner's chat",
    conversationUrl: "https://app.test/acme/langy/conv_1",
    projectId,
    projectName: "Acme",
    userId: caller.userId,
    createdAt: 0,
    expiresAt: 1_000,
    command: "npx langwatch@latest langy --share-control",
  }));
  const presence = createApiFixture<LangyPanelLocalMembers["runtime"]["presence"]>({
    getByConversationId: async () => connected,
    readPolicy: async () => false,
    writePolicy: touched,
    deregister: touched,
  });
  const workspace = createApiFixture<LangyPanelLocalMembers["runtime"]["workspace"]>({
    nudge: touched,
  });
  const runtime = createApiFixture<LangyPanelLocalMembers["runtime"]>({
    presence,
    requests: createApiFixture<LangyPanelLocalMembers["runtime"]["requests"]>({
      findOpenForConversation: async () => [],
      wasApproved: async () => false,
      revokeConversationBindings: touched,
      create: created,
    }),
    waits:
      waits ??
      createApiFixture<LangyPanelLocalMembers["runtime"]["waits"]>({
        answer: touched,
        getWait: async () => card,
      }),
    workspace,
    skipPolicy: LocalSkipPolicyService.create({ presence, workspace }),
  });
  const instance = LangyPanelLocalService.create({
    access: LangyPanelAccessService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ getOrganizationId: async () => "org_1" }),
      authz: createApiFixture<AuthzApi>({ isDemoProject: () => false }),
    }),
    conversations: createApiFixture<LangyPanelLocalMembers["conversations"]>({
      findByIdVisible: async () => conversation,
      getLatestLocalControlRequest: async () => ({ kind: "no_request_recorded" }),
    }),
    runtime,
    commands: createApiFixture<LangyPanelLocalMembers["commands"]>({
      changeLocalPolicy: touched,
      disconnectLocalWorkspace: touched,
      requestLocalControl: requested,
    }),
    workspace: createApiFixture<LangyPanelLocalMembers["workspace"]>({
      getCodeAccessPreference: async () => ({ preference: null }),
    }),
    projects: createApiFixture<ProjectApi>({
      findIdentity: async () => ({
        id: projectId,
        name: "Acme",
        slug: "acme",
        teamId: "team_1",
        organizationId: "org_1",
        isPersonal: false,
        ownerUserId: null,
        kind: "application",
      }),
    }),
    baseHost: "https://app.test",
    turnAccess: turnAccess ?? { findTurnSender: async () => turnSender },
  });
  return { instance, touched, requested, created };
}

/** The panel answering `card` in place, as `userId`. */
function answerCardAs(instance: LangyPanelLocalService, userId: string) {
  return instance.answerLocalQuestion({
    caller: { userId, name: userId, email: null },
    projectId,
    conversationId,
    waitId: card.waitId,
    answers: [{ question: "Delete it?", selected: ["Yes, delete"] }],
  });
}

describe("a teammate reading a shared conversation", () => {
  describe("when they act on its folder", () => {
    /** @scenario "A teammate reading a shared conversation cannot act on its folder" */
    it.each([
      {
        action: "answering a permission card",
        act: (s: LangyPanelLocalService) =>
          s.answerLocalPermission({
            caller,
            projectId,
            conversationId,
            waitId: "wait_1",
            decision: "allow_once",
          }),
      },
      {
        action: "switching the permission checks off",
        act: (s: LangyPanelLocalService) =>
          s.setLocalPolicy({ caller, projectId, conversationId, skipPermissions: true }),
      },
      {
        action: "closing the folder",
        act: (s: LangyPanelLocalService) =>
          s.disconnectLocalWorkspace({ caller, projectId, conversationId }),
      },
      {
        action: "asking for the folder again",
        act: (s: LangyPanelLocalService) =>
          s.renewLocalControlRequest({ caller, projectId, conversationId }),
      },
    ])("answers not found and touches nothing when $action", async ({ act }) => {
      const { instance, touched } = service();

      await expect(act(instance)).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(touched).not.toHaveBeenCalled();
    });
  });

  describe("when they open the conversation", () => {
    /** @scenario "A teammate reading a shared conversation still sees its folder state" */
    it("reads the folder as connected", async () => {
      const { instance } = service();

      const status = await instance.getPanelLocalWorkspace({ caller, projectId, conversationId });

      expect(status).toMatchObject({
        connected: true,
        workspace: { root: "/home/owner/repo", hostname: "owner-mbp" },
        skipPermissions: false,
        pendingRequest: null,
        requestState: "approved",
      });
    });
  });
});

describe("asking for the folder again", () => {
  describe("given a conversation that is not mine", () => {
    /** @scenario "A fresh request can only be opened on my own conversation" */
    it("answers not found and records no request", async () => {
      const { instance, created, requested } = service();

      await expect(
        instance.renewLocalControlRequest({ caller, projectId, conversationId }),
      ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
      expect(created).not.toHaveBeenCalled();
      expect(requested).not.toHaveBeenCalled();
    });
  });

  describe("given my own conversation whose request expired", () => {
    /** @scenario "Trying again opens a fresh request on the same card" */
    it("records a fresh request for the same conversation and sends no message", async () => {
      const { instance, created, requested } = service({ conversation: owned });

      const renewed = await instance.renewLocalControlRequest({
        caller,
        projectId,
        conversationId,
      });

      expect(renewed).toEqual({ expiresAt: "1970-01-01T00:00:01.000Z" });
      expect(created).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "teammate", conversationId }),
      );
      expect(requested).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId, requestId: "request_2", userId: "teammate" }),
      );
    });
  });
});

describe("answering a card in place in a team conversation", () => {
  const team: LangyConversationDetail = { ...sharedByAnother, visibility: "team" };

  describe("given the card is on a turn a teammate sent", () => {
    describe("when the conversation's starter answers it", () => {
      /** @scenario "The starter cannot answer a card of a teammate's turn in place" */
      it("answers not found and records no answer", async () => {
        const { instance, touched } = service({
          conversation: { ...team, isOwn: true },
          turnSender: caller.userId,
        });

        await expect(answerCardAs(instance, "owner")).rejects.toMatchObject({
          code: "langy_conversation_not_found",
        });
        expect(touched).not.toHaveBeenCalled();
      });
    });

    describe("when that teammate answers it", () => {
      /** @scenario "A team member answers a card of a turn they sent in place" */
      it("records their answer", async () => {
        const { instance, touched } = service({
          conversation: { ...team, isOwn: false },
          turnSender: caller.userId,
        });

        await expect(answerCardAs(instance, caller.userId)).resolves.toEqual({ answered: true });
        expect(touched).toHaveBeenCalledWith(
          expect.objectContaining({ waitId: card.waitId, userId: caller.userId }),
        );
      });
    });
  });
});

describe("approving a command permission on a connected folder in a team conversation", () => {
  const team: LangyConversationDetail = { ...sharedByAnother, visibility: "team" };

  /** The panel approving `card` once, as `userId`. */
  function approveAs(instance: LangyPanelLocalService, userId: string) {
    return instance.answerLocalPermission({
      caller: { userId, name: userId, email: null },
      projectId,
      conversationId,
      waitId: card.waitId,
      decision: "allow_once",
    });
  }

  describe("given the card is on a turn a teammate sent", () => {
    describe("when that teammate approves it", () => {
      /** @scenario "A team member cannot approve a command permission on the folder's owner's folder" */
      it("answers not found and records no answer", async () => {
        const { instance, touched } = service({
          conversation: { ...team, isOwn: false },
          turnSender: caller.userId,
        });

        await expect(approveAs(instance, caller.userId)).rejects.toMatchObject({
          code: "langy_conversation_not_found",
        });
        expect(touched).not.toHaveBeenCalled();
      });
    });

    describe("when the folder's owner approves it", () => {
      /** @scenario "The folder's owner approves a command permission on a teammate's turn" */
      it("records their answer", async () => {
        const { instance, touched } = service({
          conversation: { ...team, isOwn: true },
          turnSender: caller.userId,
        });

        await expect(approveAs(instance, "owner")).resolves.toEqual({ answered: true });
        expect(touched).toHaveBeenCalledWith(
          expect.objectContaining({ waitId: card.waitId, userId: "owner" }),
        );
      });
    });
  });
});

/**
 * A teammate's team turn, admitted at 0 with its handoff kept alive by the relay's heartbeat,
 * raises a question card at `raisedAt` minutes and its sender answers it in place at `answeredAt`.
 */
async function answerLateCard({ raisedAt, answeredAt }: { raisedAt: number; answeredAt: number }) {
  let at = 1_760_000_000_000;
  const turn = { projectId, conversationId, turnId: "turn_1" };
  const liveHandoff = { ...turn, actorUserId: caller.userId } as LangyTurnHandoff;
  const turnAccess = lapsingTurnAccess({
    now: () => at,
    handoffs: { read: async () => ({ kind: "hit", handoff: liveHandoff }) },
  });
  await turnAccess.grant({ ...turn, userId: caller.userId });
  const repositories = MemoryLangyRepositories.create();
  const { waits } = LangyLocalControlRuntimeService.create({
    calls: repositories.localCalls,
    userWaits: LangyLocalUserWaitRedisRepository.create({
      store: memorySessionState({ now: () => at }),
    }),
    controlRequests: repositories.localControlRequests,
    presence: LangyLocalPresenceRedisRepository.create({ store: memorySessionState() }),
    workspace: MemoryLangyLocalWorkspaceChannel.create(),
    projects: { getOrganizationId: async () => "org_1", getSlug: async () => "acme" },
    mintSessionKey: async () => ({ token: "sk-lw-test", apiKeyId: "key_1" }),
    events: { startUserWait: async () => undefined, endUserWait: async () => undefined },
    buffer: repositories.tokenBuffer.open(),
    now: () => at,
    // As the app wires it: raising a card rewrites its turn's sender record.
    onRaised: (raisedTurn) => turnAccess.refreshTurnSender(raisedTurn),
  });
  const { instance } = service({
    conversation: { ...sharedByAnother, visibility: "team" },
    waits,
    turnAccess,
  });

  at += raisedAt * 60_000;
  const raised = await waits.startQuestion({
    ...turn,
    questions: [{ question: "Delete it?", options: [{ label: "Yes, delete" }] }],
  });
  at += (answeredAt - raisedAt) * 60_000;
  const answer = instance.answerLocalQuestion({
    caller,
    projectId,
    conversationId,
    waitId: raised.waitId,
    answers: [{ question: "Delete it?", selected: ["Yes, delete"] }],
  });
  return { answer, recorded: async () => waits.getWait(raised.waitId) };
}

describe("answering a card raised late in a long team turn", () => {
  describe("given a teammate's turn raised a question card twenty-two minutes in", () => {
    describe("when that teammate answers it in place at thirty minutes", () => {
      /** @scenario "A team member's answer to a card raised late in a long turn is recorded" */
      it("records their answer", async () => {
        const { answer, recorded } = await answerLateCard({ raisedAt: 22, answeredAt: 30 });

        await expect(answer).resolves.toEqual({ answered: true });
        expect(await recorded()).toMatchObject({ state: "answered", answeredBy: caller.userId });
      });
    });
  });

  describe("given a teammate's turn raised its first card thirty minutes in", () => {
    describe("when that teammate answers it in place at thirty-five minutes", () => {
      /** @scenario "A team member's answer to a turn's first card raised thirty minutes in is recorded" */
      it("records their answer", async () => {
        const { answer, recorded } = await answerLateCard({ raisedAt: 30, answeredAt: 35 });

        await expect(answer).resolves.toEqual({ answered: true });
        expect(await recorded()).toMatchObject({ state: "answered", answeredBy: caller.userId });
      });
    });
  });
});

describe("answering a card in place in my own private conversation", () => {
  /** @scenario "The owner of a private conversation answers its card in place" */
  it("records my answer without asking who sent the turn", async () => {
    const { instance, touched } = service({ conversation: owned });

    await expect(answerCardAs(instance, caller.userId)).resolves.toEqual({ answered: true });
    expect(touched).toHaveBeenCalledWith(expect.objectContaining({ waitId: card.waitId }));
  });
});
