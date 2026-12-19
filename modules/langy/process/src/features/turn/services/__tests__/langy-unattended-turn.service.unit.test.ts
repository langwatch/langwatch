/**
 * The door a module starts an unattended turn through: every refusal comes before anything is
 * counted, claimed or started, and the count is the turn's to make once it is claimed.
 * @vitest-environment node
 * @see modules/langy/specs/langy-unattended-turn.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  LANGY_TEAM_ACTOR_USER_ID,
  type LangyStartPersonUnattendedTurnInput,
  type LangyStartTeamUnattendedTurnInput,
  LangyTurnInProgressError,
} from "@langwatch/langy-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { LangyConversationOwnership } from "../../../../rules/langy-conversation-scope.rules.ts";
import type { LangyActorUserReader } from "../../../../services/langy-actor-session.service.ts";
import {
  LANGY_TEAM_READ,
  type LangyTeamReadAnswer,
} from "../../../../services/langy-team-read-gate.service.ts";
import type { StartConversationTurnInput } from "../langy-turn-shared.service.ts";
import {
  LANGY_TEAM_UNATTENDED_TURN_FLAG,
  LangyUnattendedTurnService,
} from "../langy-unattended-turn.service.ts";

const PROJECT_ID = "project-1";
const USER_ID = "user-1";

const users = ({
  found,
  deactivated,
  lookedUp,
}: {
  found: boolean;
  deactivated: boolean;
  lookedUp: string[];
}): LangyActorUserReader => ({
  findById: async ({ id }) => {
    lookedUp.push(id);
    if (!found) return null;
    return {
      id,
      name: "Riley",
      email: "riley@example.test",
      emailVerified: true,
      image: null,
      pendingSsoSetup: false,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      lastLoginAt: null,
      deactivatedAt: deactivated ? new Date(0) : null,
    };
  },
});

function harness({
  userExists = true,
  deactivated = false,
  kind = "application",
  langyReleased = true,
  replay = false,
  ownership = "owned",
  stored = { origin: "run", visibility: "private" },
  teamAnswer = LANGY_TEAM_READ.MEMBER,
  busy = false,
  teamTurnsReleased = true,
  teamReleaseAnswer = LANGY_TEAM_READ.MEMBER,
}: {
  userExists?: boolean;
  deactivated?: boolean;
  kind?: string;
  langyReleased?: boolean;
  /** The turn below answers a turn it already took, as it does for a retried run. */
  replay?: boolean;
  /** The schedule's conversation, as the person's ownership read and their visible read see it. */
  ownership?: LangyConversationOwnership;
  stored?: { origin: string; visibility: string } | null;
  teamAnswer?: LangyTeamReadAnswer;
  /** Another turn holds the conversation. */
  busy?: boolean;
  /** `release_langy_team_unattended_turn_enabled` answers on for the project. */
  teamTurnsReleased?: boolean;
  /** What the team gate answers a turn with no person in it. */
  teamReleaseAnswer?: LangyTeamReadAnswer;
} = {}) {
  const counted: string[] = [];
  const started: StartConversationTurnInput[] = [];
  const lookedUp: string[] = [];
  const visibleReads: { userId: string; team?: () => Promise<LangyTeamReadAnswer> }[] = [];
  const service = LangyUnattendedTurnService.create({
    users: users({ found: userExists, deactivated, lookedUp }),
    projects: createApiFixture<Pick<ProjectApi, "findIdentity">>({
      findIdentity: async (id) => ({
        id,
        name: "Shop",
        slug: "shop",
        teamId: "team-1",
        organizationId: "organization-1",
        isPersonal: false,
        ownerUserId: null,
        kind,
      }),
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key) =>
        key === LANGY_TEAM_UNATTENDED_TURN_FLAG ? teamTurnsReleased : langyReleased,
    }),
    bounds: {
      assertUnattendedTurnWithinBounds: async ({ projectId }) => void counted.push(projectId),
    },
    conversations: {
      findOwnership: async () => ownership,
      findByIdVisible: async (read) => {
        visibleReads.push(read);
        return stored;
      },
    },
    teamGate: { ask: async () => teamAnswer, askForTeam: async () => teamReleaseAnswer },
    turns: {
      startUnattendedTurn: async (input) => {
        if (busy) throw new LangyTurnInProgressError();
        started.push(input);
        // The turn counts itself once it is claimed; a replay is answered before that.
        if (!replay) await input.unattended.countTurn();
        return { conversationId: "conversation-1", turnId: "turn-1" };
      },
    },
  });
  const start = (over: Partial<LangyStartPersonUnattendedTurnInput> = {}) =>
    service.start({
      projectId: PROJECT_ID,
      userId: USER_ID,
      idempotencyKey: "insight-daily-run:schedule-1:run-1",
      text: "Read the board.",
      title: "Daily insights - Costs - 2026-10-09",
      ...over,
    });
  const startAsTeam = (over: Partial<LangyStartTeamUnattendedTurnInput> = {}) =>
    service.start({
      projectId: PROJECT_ID,
      actor: { kind: "team" },
      visibility: "team",
      idempotencyKey: "insight-daily-run:schedule-1:run-1",
      text: "Read the board.",
      ...over,
    });
  return { start, startAsTeam, counted, started, lookedUp, visibleReads };
}

describe("LangyUnattendedTurnService", () => {
  describe("given a person with Langy access in an application project", () => {
    /** @scenario "An unattended turn starts a new conversation marked as a run" */
    it("starts a turn as that person, in a conversation of its own, under the given title", async () => {
      const { start, counted, started } = harness();

      await expect(start()).resolves.toEqual({
        conversationId: "conversation-1",
        turnId: "turn-1",
      });

      expect(counted).toEqual([PROJECT_ID]);
      expect(started).toEqual([
        {
          projectId: PROJECT_ID,
          idempotencyKey: "insight-daily-run:schedule-1:run-1",
          session: { user: { id: USER_ID, name: "Riley", email: "riley@example.test" } },
          requestedConversationId: null,
          messages: [{ role: "user", parts: [{ type: "text", text: "Read the board." }] }],
          isRetry: false,
          turnContext: {},
          unattended: {
            title: "Daily insights - Costs - 2026-10-09",
            countTurn: expect.any(Function),
          },
        },
      ]);
    });

    it("counts nothing itself when the turn below answers a replay", async () => {
      const { start, counted, started } = harness({ replay: true });

      await start();

      expect(started).toHaveLength(1);
      expect(counted).toEqual([]);
    });
  });

  describe("given a person whose account was deactivated", () => {
    /** @scenario "A deactivated person is refused an unattended turn" */
    it("refuses before any turn is counted or started", async () => {
      const { start, counted, started } = harness({ deactivated: true });

      await expect(start()).rejects.toMatchObject({ code: "langy_unattended_actor_deactivated" });

      expect(counted).toEqual([]);
      expect(started).toEqual([]);
    });
  });

  describe("given a user id no user has", () => {
    /** @scenario "A person who no longer exists is refused an unattended turn" */
    it("refuses before any turn is counted or started", async () => {
      const { start, counted, started } = harness({ userExists: false });

      await expect(start()).rejects.toMatchObject({ code: "langy_unattended_actor_missing" });

      expect(counted).toEqual([]);
      expect(started).toEqual([]);
    });
  });

  describe("given a person Langy is not released to in the project", () => {
    /** @scenario "A person without Langy access is refused an unattended turn" */
    it("refuses before any turn is counted or started", async () => {
      const { start, counted, started } = harness({ langyReleased: false });

      await expect(start()).rejects.toMatchObject({ code: "langy_unattended_no_langy_access" });

      expect(counted).toEqual([]);
      expect(started).toEqual([]);
    });
  });

  describe("given an aggregate project", () => {
    /** @scenario "An aggregate project takes no unattended turn" */
    it("refuses before any turn is counted or claimed", async () => {
      const { start, counted, started } = harness({ kind: "aggregate" });

      await expect(start()).rejects.toMatchObject({ code: "aggregate_project_is_read_only" });

      expect(counted).toEqual([]);
      expect(started).toEqual([]);
    });
  });

  describe("given the schedule's run conversation", () => {
    /** @scenario "An unattended turn given its schedule's conversation continues it" */
    it("posts the turn into that conversation rather than a new one", async () => {
      const { start, started } = harness();

      await start({ conversationId: "conversation-run" });

      expect(started).toMatchObject([{ requestedConversationId: "conversation-run" }]);
      expect(started[0]).not.toHaveProperty("queueWhenBusy");
    });

    describe("when the conversation is a team run and the person is on the team", () => {
      it("continues it", async () => {
        const { start, started } = harness({
          ownership: "other_team",
          stored: { origin: "run", visibility: "team" },
        });

        await start({ conversationId: "conversation-run", visibility: "team" });

        expect(started).toMatchObject([{ requestedConversationId: "conversation-run" }]);
      });
    });
  });

  describe("given a conversation the person started in the panel", () => {
    /** @scenario "An unattended turn given a conversation that is not a run is refused" */
    it("refuses before any turn is started", async () => {
      const { start, started } = harness({
        stored: { origin: "interactive", visibility: "private" },
      });

      await expect(start({ conversationId: "conversation-chat" })).rejects.toMatchObject({
        code: "langy_unattended_not_a_run",
      });
      expect(started).toEqual([]);
    });
  });

  describe("given a private run conversation asked for as team", () => {
    /** @scenario "An unattended turn given a run of another visibility is refused" */
    it("refuses with not a run", async () => {
      const { start, started } = harness();

      await expect(
        start({ conversationId: "conversation-run", visibility: "team" }),
      ).rejects.toMatchObject({ code: "langy_unattended_not_a_run" });
      expect(started).toEqual([]);
    });
  });

  describe("given an archived or missing conversation", () => {
    /** @scenario "An unattended turn given an archived or missing conversation is refused as gone" */
    it.each(["archived", "missing"] as const)("refuses a %s one as gone", async (ownership) => {
      const { start, started } = harness({ ownership, stored: null });

      await expect(start({ conversationId: "conversation-old" })).rejects.toMatchObject({
        code: "langy_conversation_gone",
      });
      expect(started).toEqual([]);
    });
  });

  describe("given a run conversation whose turn is running", () => {
    /** @scenario "An unattended turn given a busy conversation is refused as busy" */
    it("refuses as busy, so the schedule retries", async () => {
      const { start } = harness({ busy: true });

      await expect(start({ conversationId: "conversation-run" })).rejects.toMatchObject({
        code: "langy_turn_in_progress",
      });
    });
  });

  describe("given a project where team Langy is off", () => {
    /** @scenario "A team run while team Langy is off is refused" */
    it("refuses a team run before any turn is started", async () => {
      const { start, started } = harness({ teamAnswer: LANGY_TEAM_READ.NO_TEAM });

      await expect(start({ visibility: "team" })).rejects.toMatchObject({
        code: "langy_unattended_team_unavailable",
      });
      expect(started).toEqual([]);
    });
  });

  describe("given a team turn with no person in it", () => {
    /** @scenario "A team turn has no person in it" */
    it("starts the turn as the team, looking nobody up", async () => {
      const { startAsTeam, started, lookedUp, counted } = harness();

      await expect(startAsTeam()).resolves.toEqual({
        conversationId: "conversation-1",
        turnId: "turn-1",
      });

      expect(lookedUp).toEqual([]);
      expect(counted).toEqual([PROJECT_ID]);
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        session: { user: { id: LANGY_TEAM_ACTOR_USER_ID, name: null, email: null } },
        requestedConversationId: null,
        turnContext: {},
        unattended: { teamActor: { team: expect.any(Function) } },
      });
      await expect(started[0]!.unattended!.teamActor!.team()).resolves.toBe(LANGY_TEAM_READ.MEMBER);
    });

    /** @scenario "A project schedule's first turn starts its team conversation" */
    it("asks for a new team conversation marked as a run", async () => {
      const { startAsTeam, started } = harness();

      await startAsTeam({ title: "Daily insights - Costs - 2026-10-09" });

      expect(started[0]).toMatchObject({
        visibility: "team",
        unattended: { title: "Daily insights - Costs - 2026-10-09" },
      });
    });

    /** @scenario "A project schedule's turn is posted into its schedule's team conversation" */
    it("continues the schedule's team run conversation, read with the team's answer", async () => {
      const { startAsTeam, started, visibleReads } = harness({
        ownership: "other_team",
        stored: { origin: "run", visibility: "team" },
      });

      await startAsTeam({ conversationId: "conversation-run" });

      expect(started).toMatchObject([{ requestedConversationId: "conversation-run" }]);
      expect(started[0]).not.toHaveProperty("visibility");
      expect(visibleReads).toHaveLength(1);
      expect(visibleReads[0]!.userId).toBe(LANGY_TEAM_ACTOR_USER_ID);
      await expect(visibleReads[0]!.team?.()).resolves.toBe(LANGY_TEAM_READ.MEMBER);
    });

    /** @scenario "A team turn names its traces and evaluations to Langy" */
    it("hands the trace and evaluation ids to the turn as page chips", async () => {
      const { startAsTeam, started } = harness();

      await startAsTeam({ context: { traceIds: ["trace-1"], evaluationIds: ["evaluation-1"] } });

      expect(started[0]!.turnContext).toEqual({
        pageContext: [
          { kind: "trace", ref: "trace-1", label: "Trace" },
          { kind: "evaluation", ref: "evaluation-1", label: "Evaluation" },
        ],
      });
    });

    /** @scenario "A team turn records its caller's key and cost cap on its accepted event" */
    it("hands the cost attribution to the turn", async () => {
      const { startAsTeam, started } = harness();

      await startAsTeam({ costAttribution: { kind: "evaluation", monitorId: "monitor-1" } });

      expect(started[0]!.unattended!.teamActor!.costAttribution).toEqual({
        kind: "evaluation",
        monitorId: "monitor-1",
      });
    });

    /** @scenario "A team turn records its source on its accepted event" */
    it("hands the source to the turn, and none when the caller names none", async () => {
      const source = { kind: "insight_schedule", ref: { scheduleId: "schedule-1" } };
      const { startAsTeam, started } = harness();

      await startAsTeam({ source });
      await startAsTeam({ idempotencyKey: "insight-daily-run:schedule-1:run-2" });

      expect(started[0]!.unattended!.teamActor!.source).toEqual(source);
      expect(started[1]!.unattended!.teamActor).not.toHaveProperty("source");
    });
  });

  describe("given a team turn while team turns are not released", () => {
    /** @scenario "A team turn is refused while team turns are not released" */
    it("refuses before any turn is counted or started", async () => {
      const { startAsTeam, counted, started } = harness({ teamTurnsReleased: false });

      await expect(startAsTeam()).rejects.toMatchObject({
        code: "langy_unattended_team_unavailable",
        retryable: false,
      });
      expect(counted).toEqual([]);
      expect(started).toEqual([]);
    });
  });

  describe("given a team turn while team Langy is off", () => {
    /** @scenario "A team turn is refused while team Langy is off" */
    it("refuses before any turn is counted or started", async () => {
      const { startAsTeam, started } = harness({ teamReleaseAnswer: LANGY_TEAM_READ.NO_TEAM });

      await expect(startAsTeam()).rejects.toMatchObject({
        code: "langy_unattended_team_unavailable",
      });
      expect(started).toEqual([]);
    });
  });

  describe("given a team turn where Langy is off for the project", () => {
    /** @scenario "A team turn is refused where Langy is off for the project" */
    it("refuses before any turn is counted or started", async () => {
      const { startAsTeam, started } = harness({ langyReleased: false });

      await expect(startAsTeam()).rejects.toMatchObject({
        code: "langy_unattended_no_langy_access",
        retryable: false,
      });
      expect(started).toEqual([]);
    });
  });

  describe("given a team turn in an aggregate project", () => {
    /** @scenario "A project schedule's turn is refused in an aggregate project" */
    it("refuses as read only before any turn is started", async () => {
      const { startAsTeam, started } = harness({ kind: "aggregate" });

      await expect(startAsTeam()).rejects.toMatchObject({
        code: "aggregate_project_is_read_only",
      });
      expect(started).toEqual([]);
    });
  });
});
