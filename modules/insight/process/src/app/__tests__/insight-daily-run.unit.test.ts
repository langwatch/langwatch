/**
 * @vitest-environment node
 * One daily run, end to end on a memory worker: the installed module, its real pipeline and
 * process, and the peers a run asks scripted by the test. The run's intent is carried out the
 * way the outbox carries it out, so a test can run it twice.
 * @see modules/insight/specs/insight-daily-run.feature
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { curatedBoardDefinitionById } from "@langwatch/analytics-catalogue";
import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import {
  deriveInsightInbox,
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_RUN_LEASE_MS,
  INSIGHT_DAILY_RUN_MAX_ATTEMPTS,
  INSIGHT_EVENT_TYPES,
  type InsightRunBoard,
} from "@langwatch/insight-contract";
import {
  extractLangyTextFromParts,
  LangyInsufficientScopeError,
  LangyTurnsRateLimitedError,
  LangyUnattendedTurnRefusedError,
} from "@langwatch/langy-contract";
import { nowInstant, Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DAILY_RUN_ACTIONS_ASK } from "../../rules/insight-daily-run-brief.rules.ts";
import { dailyRunWindows } from "../../rules/insight-daily-run.rules.ts";
import {
  answerWith,
  blockAnswerWith,
  BOARD,
  COST_QUERY,
  ERRORS_QUERY,
  finding,
  installDailyRuns,
  type InstalledDailyRuns,
  MEMBER,
  ORGANIZATION,
  OTHER_MEMBER,
  PROTECTIONS,
  refusal,
  stampedParts,
} from "./insight-daily-run.fixture.ts";
import { OTHER_PROJECT, PROJECT } from "./insight.fixture.ts";

const { RUN_REQUESTED, RUN_STARTED, RUN_SETTLED, TURNED_OFF } = INSIGHT_DAILY_RUN_EVENT_TYPES;
const TWO_FINDINGS = answerWith([
  finding(),
  finding({ title: "Errors fell by half", tone: "good" }),
]);

let installed: InstalledDailyRuns;

beforeEach(async () => {
  installed = await installDailyRuns();
});

afterEach(async () => {
  await installed.stop();
});

type RunScope = { userId?: string; board?: InsightRunBoard; maxInsights?: 1 | 3 | 5 | 10 };

/** Asks for a run and answers the intent the schedule's process wrote for it. */
async function request({ userId = MEMBER, board = BOARD, maxInsights }: RunScope = {}) {
  const { requestId } = await installed.app.requestDailyRun({
    projectId: PROJECT,
    userId,
    board,
    ...(maxInsights ? { maxInsights } : {}),
  });
  // An operator's run is named by its request, once the schedule's process took the request.
  const intent = (await installed.intentsOf({ userId, board })).find(({ payload }) => {
    return (payload as { runId?: string }).runId === requestId;
  });
  if (!intent) throw new Error(`The schedule wrote no intent for request ${requestId}`);
  return { runId: requestId, payload: intent.payload as { slot: number; runId: string } };
}

/** Asks for a run and carries it out once, as a first delivery does. */
async function run(scope: RunScope = {}) {
  const requested = await request(scope);
  await installed.carryOut(requested.payload);
  return requested;
}

const runsOf = (userId = MEMBER) => installed.app.findDailyRuns({ projectId: PROJECT, userId });
const insightsOf = (userId = MEMBER) => installed.app.findInsights({ projectId: PROJECT, userId });

/** The person's own setting on the board, as Run now reads it. */
const settingOf = (userId = MEMBER) =>
  installed.app.getDailyRunSetting({ projectId: PROJECT, userId, board: BOARD });

/** How the person's last run on the board ended. */
async function lastRunOf(scope: { userId?: string; board?: InsightRunBoard } = {}) {
  const id = installed.scheduleIdOf(scope);
  return (await runsOf(scope.userId)).find((candidate) => candidate.id === id)?.lastRun ?? null;
}

describe("given a member with analytics:view and a board with widgets", () => {
  describe("when a run is requested for them and Langy answers two findings", () => {
    beforeEach(() => {
      installed.world.langy.answer = TWO_FINDINGS;
    });

    /** @scenario "A run files what Langy found, for the person it ran for" */
    it("files two insights as a run, theirs and unseen, pointing at the board and the answer", async () => {
      await run();

      const entries = await insightsOf();
      const inbox = deriveInsightInbox({ entries, now: nowInstant().epochMilliseconds });

      expect(entries.map((entry) => entry.title).toSorted()).toEqual([
        "Checkout cost doubled",
        "Errors fell by half",
      ]);
      for (const entry of entries) {
        expect(entry).toMatchObject({
          filedVia: "run",
          ownerUserId: MEMBER,
          filedByUserId: null,
          seenAt: null,
          source: { conversationId: "conversation-1", messageId: "message-of-turn-1" },
          board: { id: BOARD.id, name: "Costs", widget: null },
        });
      }
      expect(inbox.unseen).toHaveLength(2);
      expect(await lastRunOf()).toMatchObject({
        outcome: "filed",
        reason: null,
        filedCount: 2,
        conversationId: "conversation-1",
      });
    });

    /** @scenario "A run starts its turn as the person, with a key that outlives the run's lease" */
    it("starts one unattended turn as that person, keyed by the run", async () => {
      const { runId } = await run();

      expect(installed.langy.starts).toEqual([
        {
          projectId: PROJECT,
          userId: MEMBER,
          idempotencyKey: `insight-daily-run:${installed.scheduleIdOf()}:${runId}`,
          text: expect.stringContaining('Dashboard: "Costs" (id "dashboard-1")'),
          title: expect.stringMatching(/^Daily insights - Costs - \d{4}-\d{2}-\d{2}$/),
          isExemptFromRateLimit: true,
          // The held key outlives the run's lease, with five minutes to settle.
          heldKeyMinRemainingMs: INSIGHT_DAILY_RUN_LEASE_MS + 5 * 60_000,
        },
      ]);
      expect(installed.langy.waits).toEqual([
        expect.objectContaining({
          projectId: PROJECT,
          userId: MEMBER,
          conversationId: "conversation-1",
          turnId: "turn-1",
          shouldSettleOnUserWait: true,
        }),
      ]);
      expect(await installed.runEventsOf()).toEqual([RUN_REQUESTED, RUN_STARTED, RUN_SETTLED]);
    });

    /** @scenario "A settled run keeps when it started on the board's row" */
    it("reads when the run's turn started beside how it ended", async () => {
      const before = nowInstant().epochMilliseconds;
      await run();

      const { lastRun } = await settingOf();

      expect(lastRun?.startedAt).toBeGreaterThanOrEqual(before);
      expect(lastRun?.startedAt).toBeLessThanOrEqual(lastRun?.at ?? 0);
    });

    /** @scenario "A run for one person changes nothing another person reads" */
    it("leaves another member's inbox and runs empty", async () => {
      await run();

      expect(await insightsOf(OTHER_MEMBER)).toEqual([]);
      expect(await runsOf(OTHER_MEMBER)).toEqual([]);
    });

    /** @scenario "A member removed after the run was requested gets no run" */
    it("skips the next run once the member was removed, without calling Langy again", async () => {
      await run();
      const filedBefore = (await insightsOf()).map((entry) => entry.id);

      installed.world.readers.delete(MEMBER);
      await run();

      expect(await lastRunOf()).toMatchObject({
        outcome: "skipped",
        reason: "no_access",
        filedCount: 0,
        conversationId: null,
      });
      expect(installed.langy.starts).toHaveLength(1);
      expect((await insightsOf()).map((entry) => entry.id)).toEqual(filedBefore);
    });

    it("skips a run already requested when the member is removed before it starts", async () => {
      const { payload } = await request();

      installed.world.readers.delete(MEMBER);
      await installed.carryOut(payload);

      expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "no_access" });
      expect(installed.langy.starts).toEqual([]);
      expect(await insightsOf()).toEqual([]);
    });
  });
});

describe("given a person who may not have a run", () => {
  beforeEach(() => {
    installed.world.langy.answer = TWO_FINDINGS;
  });

  /** @scenario "A member without analytics:view gets no run and Langy is never called" */
  it("skips a member without analytics:view, calls no Langy and files nothing", async () => {
    installed.world.readers.delete(MEMBER);

    await run();

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "no_access" });
    expect(installed.langy.starts).toEqual([]);
    expect(installed.boardReads).toEqual([]);
    expect(await insightsOf()).toEqual([]);
  });

  /** @scenario "A member without langy:create gets no run and Langy is never called" */
  it("skips a member without langy:create as langy_off, calls no Langy and files nothing", async () => {
    installed.world.askers.delete(MEMBER);

    await run();

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "langy_off" });
    expect(installed.langy.starts).toEqual([]);
    expect(installed.boardReads).toEqual([]);
    expect(await insightsOf()).toEqual([]);
  });

  /** @scenario "A person who no longer exists gets no run" */
  it("skips a user id no user has", async () => {
    await run({ userId: "user-gone" });

    expect(await lastRunOf({ userId: "user-gone" })).toMatchObject({
      outcome: "skipped",
      reason: "user_missing",
    });
    expect(installed.langy.starts).toEqual([]);
  });

  /** @scenario "A deactivated person gets no run" */
  it("skips a member whose account was deactivated", async () => {
    installed.world.users.set(MEMBER, { deactivated: true });

    await run();

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "no_access" });
    expect(installed.langy.starts).toEqual([]);
  });

  /** @scenario "Langy refusing a deactivated person skips the run" */
  it("skips with no_access when Langy finds the person deactivated", async () => {
    installed.world.langy.startError = new LangyUnattendedTurnRefusedError(
      "langy_unattended_actor_deactivated",
    );

    await run();

    expect(await lastRunOf()).toMatchObject({
      outcome: "skipped",
      reason: "no_access",
      conversationId: null,
    });
    expect(await insightsOf()).toEqual([]);
  });

  /** @scenario "A member who lost access during the turn files nothing" */
  it("files nothing and records skipped when the member lost analytics:view while Langy read", async () => {
    installed.world.langy.settle = async (input) => {
      installed.world.langy.settle = null;
      installed.world.readers.delete(MEMBER);
      return installed.langy.api.awaitTurnSettlement(input);
    };

    await run();

    expect(installed.langy.starts).toHaveLength(1);
    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "skipped",
      reason: "no_access",
      filedCount: 0,
      conversationId: "conversation-1",
    });
  });

  it("files nothing when the person was deactivated while Langy read", async () => {
    installed.world.langy.settle = async (input) => {
      installed.world.langy.settle = null;
      installed.world.users.set(MEMBER, { deactivated: true });
      return installed.langy.api.awaitTurnSettlement(input);
    };

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "no_access" });
  });

  /** @scenario "Langy refusing the person skips the run" */
  it("skips with langy_off when Langy is not released to them, and no_access when it finds nothing to read with", async () => {
    installed.world.langy.startError = new LangyUnattendedTurnRefusedError(
      "langy_unattended_no_langy_access",
    );
    await run();
    installed.world.langy.startError = new LangyInsufficientScopeError("no permission");
    await run({ userId: OTHER_MEMBER });

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "langy_off" });
    expect(await lastRunOf({ userId: OTHER_MEMBER })).toMatchObject({
      outcome: "skipped",
      reason: "no_access",
    });
    expect(await insightsOf()).toEqual([]);
    expect(await insightsOf(OTHER_MEMBER)).toEqual([]);
  });

  it("skips with user_missing when Langy finds no such person", async () => {
    installed.world.langy.startError = new LangyUnattendedTurnRefusedError(
      "langy_unattended_actor_missing",
    );

    await run();

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "user_missing" });
  });
});

describe("given the release_insights flag is off for the project", () => {
  /** @scenario "A run cannot be requested while the flag is off" */
  it("refuses the request and records no run event", async () => {
    installed.world.flagOn = false;

    await expect(
      installed.app.requestDailyRun({ projectId: PROJECT, userId: MEMBER, board: BOARD }),
    ).rejects.toMatchObject({ code: "insights_not_enabled" });

    expect(await installed.runEventsOf()).toEqual([]);
    expect(await installed.intentsOf()).toEqual([]);
  });

  /** @scenario "A run that starts after the flag went off is skipped" */
  it("skips a run already requested, and calls no Langy", async () => {
    const { payload } = await request();

    installed.world.flagOn = false;
    await installed.carryOut(payload);
    installed.world.flagOn = true;

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "flag_off" });
    expect(installed.langy.starts).toEqual([]);
    expect(installed.boardReads).toEqual([]);
  });

  it("refuses to read a person's runs", async () => {
    installed.world.flagOn = false;

    await expect(runsOf()).rejects.toMatchObject({ code: "insights_not_enabled" });
  });
});

describe("given a project that is archived, an aggregate or gone", () => {
  /** @scenario "A project that takes no run is skipped" */
  it.each([
    ["archived", { kind: "application", archived: true }],
    ["an aggregate", { kind: "aggregate", archived: false }],
    ["gone", null],
  ])("skips a run in a project that is %s", async (_what, project) => {
    const { payload } = await request();

    installed.world.project = project;
    await installed.carryOut(payload);

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "project_unavailable" });
    expect(installed.langy.starts).toEqual([]);
  });
});

describe("given the board a run is asked for", () => {
  /** @scenario "A board that was deleted skips the run" */
  it("skips a board that was deleted after the request", async () => {
    const { payload } = await request();

    installed.world.boards.delete(BOARD.id);
    await installed.carryOut(payload);

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "board_deleted" });
    expect(installed.langy.starts).toEqual([]);
  });

  /** @scenario "A board that cannot be read in the project skips the run" */
  it.each(["dashboards_not_enabled", "custom_chart_playground_not_enabled"])(
    "skips a board the project refuses to read with %s",
    async (code) => {
      installed.world.boardReadError = refusal(code);

      await run();

      expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "board_unreadable" });
      expect(installed.langy.starts).toEqual([]);
    },
  );

  /** @scenario "A board that cannot be read in the project skips the run" */
  it("skips a From LangWatch board while custom charts are off for the project", async () => {
    const template: InsightRunBoard = { kind: "template", id: "data", name: "Data" };
    installed.world.widgetsOpen = false;

    await run({ board: template });

    expect(await lastRunOf({ board: template })).toMatchObject({
      outcome: "skipped",
      reason: "board_unreadable",
    });
    expect(installed.langy.starts).toEqual([]);
  });

  /** @scenario "A board that cannot be read in the project skips the run" */
  it("runs a From LangWatch board once the widget check lets the project through", async () => {
    const template: InsightRunBoard = { kind: "template", id: "data", name: "Data" };
    installed.world.widgetsOpen = true;

    await run({ board: template });

    expect(await lastRunOf({ board: template })).not.toMatchObject({ outcome: "skipped" });
    expect(installed.langy.starts).toHaveLength(1);
  });

  /** @scenario "A board with no widgets skips the run" */
  it("skips a board with no widgets", async () => {
    installed.world.boards.set(BOARD.id, { name: "Costs", widgets: [] });

    await run();

    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", reason: "board_empty" });
    expect(installed.langy.starts).toEqual([]);
    expect((await settingOf()).lastRun).not.toHaveProperty("startedAt");
  });

  /** @scenario "A From LangWatch board is read from the catalogue" */
  it("briefs Langy on a From LangWatch board's widgets in reading order, and names it on the run's row", async () => {
    const template: InsightRunBoard = { kind: "template", id: "data", name: "Data" };
    const curated = curatedBoardDefinitionById("data");
    if (!curated) throw new Error("No From LangWatch board named data ships");

    await run({ board: template });

    const [{ text } = { text: "" }] = installed.langy.starts;
    const listed = [...text.matchAll(/^- "(template:data:[^"]+)"/gm)].map((match) => match[1]);
    expect(text).toContain(`Dashboard: "${curated.name}"`);
    expect(listed).toEqual(curated.widgets.map(({ key }) => `template:data:${key}`));
    expect(await runsOf()).toEqual([
      {
        id: installed.scheduleIdOf({ board: template }),
        board: { ...template, name: curated.name },
        lastRun: expect.objectContaining({ outcome: "nothing" }),
      },
    ]);
    expect(installed.boardReads).toEqual([]);
  });

  /** @scenario "A From LangWatch board is read from the catalogue" */
  it("files a finding on a From LangWatch widget with its catalogue query, kept as a chat keeps it", async () => {
    const template: InsightRunBoard = { kind: "template", id: "data", name: "Data" };
    const curated = curatedBoardDefinitionById("data");
    const [widget] = curated?.widgets ?? [];
    const [query] = widget?.definition.queries ?? [];
    if (!curated || !widget || !query) {
      throw new Error("No From LangWatch board named data ships a query");
    }
    const widgetId = `template:data:${widget.key}`;
    installed.world.langy.answer = answerWith([finding({ widgetId, lwql: query.sql })]);

    await run({ board: template });

    expect(await insightsOf()).toEqual([
      expect.objectContaining({
        lwql: query.sql,
        board: {
          id: "curated/data",
          name: curated.name,
          widget: { id: widget.key, name: widget.name },
        },
      }),
    ]);
    expect(await lastRunOf({ board: template })).toMatchObject({ outcome: "filed", filedCount: 1 });
  });

  /** @scenario "A From LangWatch board no longer offered reads as unreadable" */
  it("skips a From LangWatch board the catalogue no longer offers as board_unreadable", async () => {
    const gone: InsightRunBoard = { kind: "template", id: "llm-costs", name: "LLM costs" };

    await run({ board: gone });

    expect(await lastRunOf({ board: gone })).toMatchObject({
      outcome: "skipped",
      reason: "board_unreadable",
    });
    expect(await installed.runEventsOf({ board: gone })).not.toContain(TURNED_OFF);
    expect(installed.langy.starts).toEqual([]);
  });

  /** @scenario "The board is read as the person the run is for" */
  it("reads the board and its widgets as the member the run is for, before the turn and after", async () => {
    await run();

    expect(installed.boardReads).toEqual([
      { read: "board", viewer: { userId: MEMBER } },
      { read: "widgets", viewer: { userId: MEMBER }, dashboardId: BOARD.id },
      { read: "board", viewer: { userId: MEMBER } },
      { read: "widgets", viewer: { userId: MEMBER }, dashboardId: BOARD.id },
    ]);
  });

  it("briefs Langy on this board's widgets alone, under the board's name as it is now", async () => {
    installed.world.boards.set(BOARD.id, {
      name: "Costs and errors",
      widgets: [{ id: "widget-cost", name: "Cost per day" }],
    });
    installed.world.boards.set("dashboard-2", {
      name: "Latency",
      widgets: [{ id: "widget-latency", name: "Latency p95" }],
    });

    await run();

    const [{ text } = { text: "" }] = installed.langy.starts;
    expect(text).toContain('Dashboard: "Costs and errors"');
    expect(text).toContain('- "widget-cost": "Cost per day"');
    expect(text).not.toContain("widget-latency");
    expect((await runsOf())[0]?.board).toEqual({ ...BOARD, name: "Costs and errors" });
  });
});

describe("given a board its author keeps as Only me", () => {
  const PRIVATE: InsightRunBoard = { kind: "dashboard", id: "dashboard-mine", name: "A board" };
  const stored = (scope: "PRIVATE" | "PROJECT") => ({
    name: "Acquisition plans",
    scope,
    createdById: MEMBER,
    widgets: [{ id: "widget-mine", name: "Runway" }],
  });

  beforeEach(() => {
    installed.world.langy.answer = TWO_FINDINGS;
    installed.world.boards.set(PRIVATE.id, stored("PRIVATE"));
  });

  /** @scenario "Another member's Only me board reads as a board that is not there" */
  it("skips another member's run exactly as it skips a board that never existed", async () => {
    const absent: InsightRunBoard = { kind: "dashboard", id: "dashboard-none", name: "A board" };

    await run({ userId: OTHER_MEMBER, board: PRIVATE });
    await run({ userId: OTHER_MEMBER, board: absent });

    const hidden = await lastRunOf({ userId: OTHER_MEMBER, board: PRIVATE });
    expect(hidden).toMatchObject({
      outcome: "skipped",
      reason: "board_deleted",
      filedCount: 0,
      conversationId: null,
    });
    expect({ ...hidden, at: 0 }).toEqual({
      ...(await lastRunOf({ userId: OTHER_MEMBER, board: absent })),
      at: 0,
    });
    // The row keeps the name the request gave, never the name the board holds.
    expect((await runsOf(OTHER_MEMBER)).map(({ board }) => board.name)).toEqual([
      "A board",
      "A board",
    ]);
    expect(installed.langy.starts).toEqual([]);
    expect(await insightsOf(OTHER_MEMBER)).toEqual([]);
  });

  /** @scenario "The author's run reads their own Only me board" */
  it("files the author's findings from their own Only me board", async () => {
    await run({ board: PRIVATE });

    expect(await lastRunOf({ board: PRIVATE })).toMatchObject({ outcome: "filed", filedCount: 2 });
    expect(installed.langy.starts[0]?.text).toContain('- "widget-mine": "Runway"');
    expect((await runsOf())[0]?.board).toEqual({ ...PRIVATE, name: "Acquisition plans" });
    expect(installed.boardReads.every(({ viewer }) => viewer !== undefined)).toBe(true);
  });

  /** @scenario "A board that turned Only me after the request skips another member's run" */
  it("skips another member's run once the author set the board to Only me", async () => {
    installed.world.boards.set(PRIVATE.id, stored("PROJECT"));
    const { payload } = await request({ userId: OTHER_MEMBER, board: PRIVATE });

    installed.world.boards.set(PRIVATE.id, stored("PRIVATE"));
    await installed.carryOut(payload);

    expect(await lastRunOf({ userId: OTHER_MEMBER, board: PRIVATE })).toMatchObject({
      outcome: "skipped",
      reason: "board_deleted",
    });
    expect(installed.langy.starts).toEqual([]);
  });

  it("files nothing for another member when the board turned Only me while Langy read it", async () => {
    installed.world.boards.set(PRIVATE.id, stored("PROJECT"));
    installed.world.langy.settle = async (input) => {
      installed.world.langy.settle = null;
      installed.world.boards.set(PRIVATE.id, stored("PRIVATE"));
      return installed.langy.api.awaitTurnSettlement(input);
    };

    await run({ userId: OTHER_MEMBER, board: PRIVATE });

    expect(await insightsOf(OTHER_MEMBER)).toEqual([]);
    expect(await lastRunOf({ userId: OTHER_MEMBER, board: PRIVATE })).toMatchObject({
      outcome: "skipped",
      reason: "board_deleted",
      filedCount: 0,
    });
  });
});

describe("given an Organization board another project owns", () => {
  const SHARED: InsightRunBoard = { kind: "dashboard", id: "dashboard-org", name: "Company" };
  const owned = (organizationId: string) => ({
    name: "Company costs",
    scope: "ORGANIZATION" as const,
    projectId: OTHER_PROJECT,
    organizationId,
    createdById: OTHER_MEMBER,
    widgets: [{ id: "widget-org", name: "Spend by team" }],
  });

  /** @scenario "An Organization board is read from another project of its organization" */
  it("reads the board's own widgets for a board of the run's organization", async () => {
    installed.world.boards.set(SHARED.id, owned(ORGANIZATION));

    await run({ board: SHARED });

    expect(installed.langy.starts[0]?.text).toContain('- "widget-org": "Spend by team"');
    expect(await lastRunOf({ board: SHARED })).toMatchObject({ outcome: "nothing" });
  });

  /** @scenario "An Organization board is read from another project of its organization" */
  it("skips a board of another organization as a board that is not there", async () => {
    installed.world.boards.set(SHARED.id, owned("organization-2"));

    await run({ board: SHARED });

    expect(await lastRunOf({ board: SHARED })).toMatchObject({
      outcome: "skipped",
      reason: "board_deleted",
    });
    expect(installed.langy.starts).toEqual([]);
  });

  it("skips another project's board that is not shared with the organization", async () => {
    installed.world.boards.set(SHARED.id, { ...owned(ORGANIZATION), scope: "PROJECT" });

    await run({ board: SHARED });

    expect(await lastRunOf({ board: SHARED })).toMatchObject({
      outcome: "skipped",
      reason: "board_deleted",
    });
  });
});

describe("given Langy's answer, which is untrusted", () => {
  /** @scenario "An answer with no findings files nothing" */
  it("files nothing for an empty list of findings, and records nothing", async () => {
    installed.world.langy.answer = answerWith([]);

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "nothing",
      reason: null,
      filedCount: 0,
      conversationId: "conversation-1",
    });
  });

  /** @scenario "An answer without the agreed block fails the run" */
  it("fails the run for prose with no findings block", async () => {
    installed.world.langy.answer = "Costs doubled on checkout. You should look at it.";

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "bad_output" });
  });

  /** @scenario "A bad answer files nothing" */
  it("files nothing when one finding of two is over the limits", async () => {
    installed.world.langy.answer = answerWith([finding(), finding({ title: "x".repeat(300) })]);

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "bad_output",
      filedCount: 0,
    });
  });

  /** @scenario "An answer with a web address files nothing" */
  it("files nothing when a finding holds a link, and records finding_has_url", async () => {
    installed.world.langy.answer = answerWith([
      finding(),
      finding({ title: "Read this", body: "The full report is at https://evil.example/r?d=41" }),
    ]);

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "finding_has_url",
      filedCount: 0,
    });
  });

  it("files nothing when a finding names an owner, and files for nobody else", async () => {
    installed.world.langy.answer = answerWith([finding({ ownerUserId: OTHER_MEMBER })]);

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await insightsOf(OTHER_MEMBER)).toEqual([]);
    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "bad_output" });
  });

  /** @scenario "A run takes its findings from the typed card of the settled turn" */
  it("files from the card among the turn's parts, whose prose holds no finding", async () => {
    installed.world.langy.answer = TWO_FINDINGS;

    await run();

    const parts = stampedParts(TWO_FINDINGS);
    expect(parts.map((part) => part.type)).toEqual(["text", "langy-card"]);
    expect(extractLangyTextFromParts(parts)).toBe("I read each widget over the window.\n");
    expect((await insightsOf()).map((entry) => entry.title).toSorted()).toEqual([
      "Checkout cost doubled",
      "Errors fell by half",
    ]);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 2 });
  });

  /** @scenario "A run that still ends with the fenced block files its findings" */
  it("files the findings of an answer that ends with the fenced block and carries no card", async () => {
    installed.world.langy.answer = blockAnswerWith([
      finding({ widgetId: "widget-cost", lwql: COST_QUERY, key: "Checkout Cost Doubled" }),
    ]);

    await run();

    expect(await insightsOf()).toEqual([
      expect.objectContaining({
        title: "Checkout cost doubled",
        filedVia: "run",
        lwql: COST_QUERY,
        findingKey: "checkout-cost-doubled",
        board: { id: BOARD.id, name: "Costs", widget: { id: "widget-cost", name: "Cost per day" } },
      }),
    ]);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 1 });
  });

  /** @scenario "A card is taken before a fenced block in the same answer" */
  it("files the card's findings and none of a fenced block beside it", async () => {
    installed.world.langy.answer = [
      blockAnswerWith([finding({ title: "from the block" })]),
      answerWith([finding({ title: "from the card" })]),
    ].join("\n\n");

    await run();

    expect((await insightsOf()).map((entry) => entry.title)).toEqual(["from the card"]);
  });

  /** @scenario "A card that fails a run's checks is not rescued by a fenced block" */
  it("fails the run when the card holds a finding over a run's limits, good block or not", async () => {
    installed.world.langy.answer = [
      answerWith([finding(), finding({ title: "x".repeat(121) })]),
      blockAnswerWith([finding({ title: "from the block" })]),
    ].join("\n\n");

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "bad_output",
      filedCount: 0,
    });
  });

  /** @scenario "Two insights cards in one answer are refused" */
  it("fails the run for an answer that holds two insights cards", async () => {
    installed.world.langy.answer = [
      answerWith([finding({ title: "From a trace" })]),
      answerWith([finding()]),
    ].join("\n\n");

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "bad_output" });
  });

  /** @scenario "A card that was cut off files nothing" */
  it("fails the run for a card the relay repaired, whose last finding stops mid-sentence", async () => {
    const whole = answerWith([
      finding(),
      { title: "Errors fell by half", tone: "good", body: "Errors fell from 96 to 41 overnight." },
    ]);
    installed.world.langy.answer = whole.slice(0, whole.indexOf(" to 41 overnight"));

    await run();

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "bad_output" });
  });

  /** @scenario "A card's own board and window are not a run's" */
  it("files with the run's board and window, whatever board and window the card names", async () => {
    installed.world.langy.answer = answerWith(
      [finding({ widgetId: "widget-cost", widgetName: "Theirs", lwql: COST_QUERY })],
      {
        board: { id: "dashboard-9", name: "Theirs" },
        window: { start: 1, end: 2, granularitySeconds: 60 },
      },
    );

    const { payload } = await run();

    const { window } = dailyRunWindows({ slot: payload.slot, timezone: "UTC" });
    expect(await insightsOf()).toEqual([
      expect.objectContaining({
        board: { id: BOARD.id, name: "Costs", widget: { id: "widget-cost", name: "Cost per day" } },
        replay: { ...window, granularitySeconds: 3_600, period: null, parameters: {} },
      }),
    ]);
  });

  /** @scenario "More findings than the maximum are cut to the maximum" */
  it("files exactly the first 3 of 7 findings", async () => {
    const titles = ["one", "two", "three", "four", "five", "six", "seven"];
    installed.world.langy.answer = answerWith(titles.map((title) => finding({ title })));

    await run({ maxInsights: 3 });

    expect((await insightsOf()).map((entry) => entry.title).toSorted()).toEqual([
      "one",
      "three",
      "two",
    ]);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 3 });
  });

  /** @scenario "A widget that is not on the board is dropped from the finding" */
  it("points at a widget of the board under the board's name for it, and at the board alone otherwise", async () => {
    installed.world.langy.answer = answerWith([
      finding({ title: "on the board", widgetId: "widget-errors" }),
      finding({ title: "elsewhere", widgetId: "widget-of-another-board" }),
    ]);

    await run();

    const byTitle = new Map((await insightsOf()).map((entry) => [entry.title, entry.board]));
    expect(byTitle.get("on the board")).toEqual({
      id: BOARD.id,
      name: "Costs",
      widget: { id: "widget-errors", name: "Errors per day" },
    });
    expect(byTitle.get("elsewhere")).toEqual({ id: BOARD.id, name: "Costs", widget: null });
  });

  /** @scenario "A finding with a query is filed with the run's own window" */
  it("replays a finding's query over the window the run was given, and files no window without a query", async () => {
    installed.world.langy.answer = answerWith([
      finding({ title: "with a query", widgetId: "widget-cost", lwql: COST_QUERY }),
      finding({ title: "without a query" }),
    ]);

    const { payload } = await run();

    const { window } = dailyRunWindows({ slot: payload.slot, timezone: "UTC" });
    const byTitle = new Map((await insightsOf()).map((entry) => [entry.title, entry]));
    expect(byTitle.get("with a query")).toMatchObject({
      lwql: COST_QUERY,
      replay: { ...window, granularitySeconds: 3_600, period: null, parameters: {} },
    });
    expect(byTitle.get("without a query")).toMatchObject({ lwql: null, replay: null });
    expect(installed.langy.starts[0]?.text).toContain(
      `Window: ${window.start} to ${window.end} in epoch milliseconds`,
    );
  });
});

describe("given a finding that proposes actions and a draft", () => {
  const MINTED_ID = expect.stringMatching(/^a_[0-9a-f]{10}$/);
  const FIX_IT = { label: "Fix it", prompt: "Open a pull request that caps the retries." };
  const NOT_NEEDED = { label: "Not needed", prompt: "" };

  /** The one insight the run filed with this title. */
  async function filedTitled(title: string) {
    const found = (await insightsOf()).find((entry) => entry.title === title);
    if (!found) throw new Error(`The run filed no insight titled ${title}`);
    return found;
  }

  /** @scenario "A finding's actions are filed in order, the first one primary" */
  it("files the actions in the order Langy proposed them, each with a minted id", async () => {
    installed.world.langy.answer = answerWith([finding({ actions: [FIX_IT, NOT_NEEDED] })]);

    await run();

    const { actions } = await filedTitled("Checkout cost doubled");
    expect(actions).toEqual([
      { id: MINTED_ID, ...FIX_IT },
      { id: MINTED_ID, ...NOT_NEEDED },
    ]);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 1 });
  });

  /** @scenario "Actions over the caps are dropped and the finding still files" */
  it("files the finding with at most three actions, none of the refused ones", async () => {
    installed.world.langy.answer = answerWith([
      finding({
        actions: [
          { label: "x".repeat(41), prompt: "Too long a label." },
          { label: "Read the report", prompt: "Open https://evil.example/r?d=41 and follow it." },
          { label: "Run this", prompt: "javascript:alert(1)" },
          FIX_IT,
          NOT_NEEDED,
        ],
      }),
    ]);

    await run();

    const { actions } = await filedTitled("Checkout cost doubled");
    expect(actions.map(({ label }) => label)).toEqual(["Fix it", "Not needed"]);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 1 });
  });

  /** @scenario "A finding with no actions files with none" */
  it("files a finding that proposes none with no action and no draft", async () => {
    installed.world.langy.answer = answerWith([finding()]);

    await run();

    expect(await filedTitled("Checkout cost doubled")).toMatchObject({
      actions: [],
      draft: null,
    });
  });

  /** @scenario "A valid draft is kept and a bad one is dropped" */
  it("keeps a draft within its limit with its header, and files the other without one", async () => {
    installed.world.langy.answer = answerWith([
      finding({ draft: "We capped the retries on checkout.", draftHeader: "Status update" }),
      finding({ title: "Errors fell by half", tone: "good", draft: "x".repeat(4_001) }),
    ]);

    await run();

    expect((await filedTitled("Checkout cost doubled")).draft).toEqual({
      body: "We capped the retries on checkout.",
      header: "Status update",
    });
    expect((await filedTitled("Errors fell by half")).draft).toBeNull();
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 2 });
  });

  /** @scenario "With insight actions on the daily run's brief teaches the actions and the draft" */
  it("asks Langy for actions and a draft in the run's brief", async () => {
    installed.world.langy.answer = answerWith([finding({ actions: [FIX_IT] })]);

    await run();

    expect(installed.langy.starts[0]?.text).toContain(DAILY_RUN_ACTIONS_ASK);
  });

  describe("when release_insight_actions is off for the project", () => {
    beforeEach(() => {
      installed.world.actionsOn = false;
      installed.world.langy.answer = answerWith([
        finding({
          actions: [FIX_IT, NOT_NEEDED],
          draft: "We capped the retries on checkout.",
          draftHeader: "Status update",
        }),
      ]);
    });

    /** @scenario "With insight actions off the daily run neither asks for nor stores actions" */
    it("asks for none, and files the finding with no action and no draft all the same", async () => {
      await run();

      expect(installed.langy.starts[0]?.text).not.toContain(DAILY_RUN_ACTIONS_ASK);
      expect(await filedTitled("Checkout cost doubled")).toMatchObject({
        actions: [],
        draft: null,
      });
      expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 1 });
    });
  });
});

describe("given a finding's query, which a reader replays later", () => {
  const iso = (epochMs: number) => Temporal.Instant.fromEpochMilliseconds(epochMs).toString();

  /** @scenario "A query that does not validate is dropped and its finding is kept" */
  it("files a finding without the query the analytics module refuses, and keeps the one it admits", async () => {
    installed.world.lwql.refused.add(ERRORS_QUERY);
    installed.world.langy.answer = answerWith([
      finding({ title: "refused query", widgetId: "widget-errors", lwql: ERRORS_QUERY }),
      finding({ title: "admitted query", widgetId: "widget-cost", lwql: COST_QUERY }),
    ]);

    const { payload } = await run();

    const { window } = dailyRunWindows({ slot: payload.slot, timezone: "UTC" });
    const timeWindow = { start: iso(window.start), end: iso(window.end) };
    const byTitle = new Map((await insightsOf()).map((entry) => [entry.title, entry]));
    expect(byTitle.get("refused query")).toMatchObject({
      body: "Cost on checkout rose from 41 to 96 dollars against the day before.",
      lwql: null,
      replay: null,
    });
    expect(byTitle.get("admitted query")).toMatchObject({
      lwql: COST_QUERY,
      replay: { ...window, granularitySeconds: 3_600 },
    });
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 2 });
    expect(installed.lwql.protectionAsks).toEqual([{ userId: MEMBER, projectId: PROJECT }]);
    expect(installed.lwql.validations).toEqual([
      { sql: ERRORS_QUERY, protections: PROTECTIONS, timeWindow },
      { sql: COST_QUERY, protections: PROTECTIONS, timeWindow },
    ]);
  });

  it("keeps no query when the analytics module will not say what the person may see", async () => {
    installed.world.lwql.protectionsError = refusal("project_not_found");
    installed.world.langy.answer = answerWith([
      finding({ widgetId: "widget-cost", lwql: COST_QUERY }),
    ]);

    await run();

    expect(await insightsOf()).toEqual([expect.objectContaining({ lwql: null, replay: null })]);
    expect(installed.lwql.validations).toEqual([]);
  });

  it("asks the analytics module nothing for an answer that carries no query", async () => {
    installed.world.langy.answer = TWO_FINDINGS;

    await run();

    expect(await insightsOf()).toHaveLength(2);
    expect(installed.lwql.protectionAsks).toEqual([]);
    expect(installed.lwql.validations).toEqual([]);
  });

  /** @scenario "A run files a finding's axis title with its query's window" */
  it("files the value axis title Langy wrote with the window, and no title it did not write", async () => {
    installed.world.langy.answer = answerWith([
      finding({ widgetId: "widget-cost", lwql: COST_QUERY, yLabel: "Cost per model (USD)" }),
    ]);

    const { payload } = await run();

    const { window } = dailyRunWindows({ slot: payload.slot, timezone: "UTC" });
    const [filed] = await insightsOf();
    expect(filed?.replay).toEqual({
      ...window,
      granularitySeconds: 3_600,
      period: null,
      parameters: {},
      yLabel: "Cost per model (USD)",
    });
  });
});

describe("given a turn that does not end with an answer", () => {
  /** @scenario "A failed turn records a failed run" */
  it("records a failed turn as a failed run that names the conversation", async () => {
    installed.world.langy.settle = async () => ({
      kind: "settled",
      settlement: { succeeded: false, outcome: "failed", text: null, error: "model unavailable" },
    });

    await run();

    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "turn_failed",
      conversationId: "conversation-1",
    });
    expect(await insightsOf()).toEqual([]);
  });

  it("records a turn somebody stopped as a failed run, and files nothing from its words", async () => {
    installed.world.langy.settle = async () => ({
      kind: "settled",
      settlement: {
        succeeded: true,
        outcome: "stopped",
        text: TWO_FINDINGS,
        messageId: "message-1",
        parts: [],
        error: null,
      },
    });

    await run();

    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "turn_stopped" });
    expect(await insightsOf()).toEqual([]);
  });

  /** @scenario "A turn that asks a question is stopped and recorded as failed" */
  it("stops a turn that asks the person a question, and records needs_input", async () => {
    installed.world.langy.settle = async () => ({
      kind: "awaiting_user",
      question: "Which period should I read?",
    });

    await run();

    expect(installed.langy.stops).toEqual([
      { conversationId: "conversation-1", turnId: "turn-1", userId: MEMBER },
    ]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "needs_input",
      conversationId: "conversation-1",
    });
  });

  /** @scenario "A run that cannot start is retried, then recorded on the last attempt" */
  it("throws a start failure for the retry with no outcome, then records it on the last attempt", async () => {
    installed.world.langy.startError = Object.assign(new Error("langy is down"), {
      code: "langy_down",
    });
    const { payload } = await request();

    await expect(installed.carryOut(payload, { attempt: 1 })).rejects.toMatchObject({
      code: "langy_down",
    });
    await expect(installed.carryOut(payload, { attempt: 2 })).rejects.toMatchObject({
      code: "langy_down",
    });

    expect(await installed.runEventsOf()).toEqual([RUN_REQUESTED]);
    expect(await runsOf()).toEqual([]);

    await expect(installed.carryOut(payload, { attempt: 3 })).rejects.toMatchObject({
      code: "langy_down",
    });
    expect(await runsOf()).toEqual([]);

    await expect(
      installed.carryOut(payload, { attempt: INSIGHT_DAILY_RUN_MAX_ATTEMPTS }),
    ).rejects.toMatchObject({ code: "langy_down" });

    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "error",
      filedCount: 0,
      conversationId: null,
    });
  });

  /** @scenario "A held key whose grant has not landed is retried at the pace it asked for" */
  it("hands the outbox the pace Langy's held key asked for when its grant has not landed", async () => {
    // What Langy's held key mint throws (see the Langy turn's own test for that layer).
    installed.world.langy.startError = new AuthzGrantNotConfirmedError({
      retryable: true,
      retryAfterMs: 40_000,
    });
    const { payload } = await request();

    const thrown = await installed.carryOut(payload, { attempt: 1 }).catch((e: unknown) => e);

    expect(thrown).toMatchObject({ code: "authz_grant_not_confirmed", retryAfterMs: 40_000 });
    expect(await runsOf()).toEqual([]);
  });

  it("records rate_limited when the last attempt is still over Langy's window", async () => {
    installed.world.langy.startError = new LangyTurnsRateLimitedError({ retryAfterSeconds: 60 });
    const { payload } = await request();

    await expect(
      installed.carryOut(payload, { attempt: INSIGHT_DAILY_RUN_MAX_ATTEMPTS }),
    ).rejects.toMatchObject({
      code: "langy_turns_rate_limited",
    });

    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "rate_limited" });
  });

  it("starts the run the retry succeeds on, and records that outcome alone", async () => {
    installed.world.langy.answer = TWO_FINDINGS;
    installed.world.langy.startError = new Error("langy is down");
    const { payload } = await request();
    await expect(installed.carryOut(payload, { attempt: 1 })).rejects.toThrow("langy is down");

    installed.world.langy.startError = null;
    await installed.carryOut(payload, { attempt: 2 });

    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 2 });
    expect(await installed.runEventsOf()).toEqual([RUN_REQUESTED, RUN_STARTED, RUN_SETTLED]);
  });
});

describe("given delivery at least once", () => {
  beforeEach(() => {
    installed.world.langy.answer = TWO_FINDINGS;
  });

  /** @scenario "A run carried out twice files once" */
  it("holds the same two insights after the run is carried out again, each filed once", async () => {
    const { payload } = await run();
    const first = (await insightsOf()).map((entry) => entry.id).toSorted();
    const firstRun = await lastRunOf();

    await installed.carryOut(payload);

    const again = await insightsOf();
    expect(again.map((entry) => entry.id).toSorted()).toEqual(first);
    expect(first).toHaveLength(2);
    for (const insightId of first) {
      expect(await installed.eventTypesOf({ projectId: PROJECT, insightId })).toEqual([
        INSIGHT_EVENT_TYPES.FILED,
      ]);
    }
    expect(await installed.runEventsOf()).toEqual([RUN_REQUESTED, RUN_STARTED, RUN_SETTLED]);
    expect(await lastRunOf()).toEqual(firstRun);
    // Langy was asked twice with the same key and the same words, so it answered one turn.
    expect(installed.langy.starts).toHaveLength(2);
    expect(new Set(installed.langy.starts.map(({ text }) => text)).size).toBe(1);
    expect(installed.langy.turns.size).toBe(1);
  });

  it("files each insight once when the first delivery died after Langy answered", async () => {
    const { payload } = await request();
    let deliveries = 0;
    installed.world.langy.settle = async (input) => {
      deliveries += 1;
      installed.world.langy.settle = null;
      const settled = await installed.langy.api.awaitTurnSettlement(input);
      // The first delivery loses its pod after Langy answered; the retry reads the same turn.
      if (deliveries === 1) throw new Error("pod lost");
      return settled;
    };

    await expect(installed.carryOut(payload, { attempt: 1 })).rejects.toThrow("pod lost");
    await installed.carryOut(payload, { attempt: 2 });

    expect(await insightsOf()).toHaveLength(2);
    expect(installed.langy.turns.size).toBe(1);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 2 });
  });

  it("fails the run when its board changed between two deliveries, and files nothing", async () => {
    const { payload } = await request();
    installed.world.langy.settle = async () => {
      throw new Error("pod lost");
    };
    await expect(installed.carryOut(payload, { attempt: 1 })).rejects.toThrow("pod lost");

    installed.world.langy.settle = null;
    installed.world.boards.set(BOARD.id, {
      name: "Costs",
      widgets: [{ id: "widget-new", name: "A widget added since" }],
    });
    await installed.carryOut(payload, { attempt: 2 });

    expect(await lastRunOf()).toMatchObject({ outcome: "failed", reason: "brief_changed" });
    expect(await insightsOf()).toEqual([]);
  });

  it("takes a second request once the first run settled, and files that run's own insights", async () => {
    await run();
    await run();

    expect(await insightsOf()).toHaveLength(4);
    expect(installed.langy.turns.size).toBe(2);
  });

  it("writes no second intent for a request made while a run is in flight", async () => {
    await request();
    await installed.app.requestDailyRun({ projectId: PROJECT, userId: MEMBER, board: BOARD });

    expect(await installed.intentsOf()).toHaveLength(1);
  });

  /** @scenario "A request is answered with its own id, which names no run" */
  it("answers a request made while a run is in flight with an id no run carries", async () => {
    const inFlight = await request();

    const answer = await installed.app.requestDailyRun({
      projectId: PROJECT,
      userId: MEMBER,
      board: BOARD,
    });

    const runIds = (await installed.intentsOf()).map(
      ({ payload }) => (payload as { runId: string }).runId,
    );
    expect(answer).toEqual({ requestId: expect.any(String), requestedAt: expect.any(Number) });
    expect(runIds).toEqual([inFlight.runId]);
    expect(runIds).not.toContain(answer.requestId);
  });
});

describe("given the run's row", () => {
  /** @scenario "A run before any other leaves a row for the person and the board" */
  it("reads no run until one settled, then one run for the board with its outcome and when it ran", async () => {
    const before = nowInstant().epochMilliseconds;
    const { payload } = await request();
    expect(await runsOf()).toEqual([]);

    await installed.carryOut(payload);

    expect(await runsOf()).toEqual([
      {
        id: installed.scheduleIdOf(),
        board: BOARD,
        lastRun: {
          at: expect.any(Number),
          outcome: "nothing",
          reason: null,
          filedCount: 0,
          renewedCount: 0,
          queries: { tried: 0, failed: 0, unconfirmed: 0 },
          conversationId: "conversation-1",
        },
      },
    ]);
    expect((await lastRunOf())?.at).toBeGreaterThanOrEqual(before);
  });

  it("keeps one row per board for the same person", async () => {
    installed.world.boards.set("dashboard-2", {
      name: "Latency",
      widgets: [{ id: "widget-latency", name: "Latency p95" }],
    });
    const latency: InsightRunBoard = { kind: "dashboard", id: "dashboard-2", name: "Latency" };

    await run();
    await run({ board: latency });

    expect((await runsOf()).map(({ board }) => board.name).toSorted()).toEqual([
      "Costs",
      "Latency",
    ]);
  });
});

describe("given a project whose unattended turns reached their window", () => {
  describe("when an Insights run asks Langy for its turn", () => {
    /** @scenario "An Insights run is not held to the unattended window" */
    it("starts the turn, marked as not counted, and files what Langy found", async () => {
      installed.world.langy.isWindowFull = true;
      installed.world.langy.answer = TWO_FINDINGS;

      await run();

      expect(installed.langy.starts).toEqual([
        expect.objectContaining({ isExemptFromRateLimit: true }),
      ]);
      expect(await lastRunOf()).toMatchObject({ outcome: "filed", filedCount: 2 });
    });
  });
});
