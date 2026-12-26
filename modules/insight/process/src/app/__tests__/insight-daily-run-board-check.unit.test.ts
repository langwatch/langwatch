/**
 * @vitest-environment node
 * A daily run whose board check filed a card, over the memory worker: how each later end counts
 * it, when Langy is still asked, and what the brief leaves out.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import {
  LangWatchQLInvalidQueryError,
  LangWatchQLUnknownIdentifierError,
} from "@langwatch/analytics-contract";
import { INSIGHT_DAILY_RUN_MAX_ATTEMPTS } from "@langwatch/insight-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answerWith,
  BOARD,
  COST_QUERY,
  ERRORS_QUERY,
  finding,
  installDailyRuns,
  type InstalledDailyRuns,
  MEMBER,
  OTHER_MEMBER,
  refusal,
  stampedParts,
} from "./insight-daily-run.fixture.ts";
import { onFirstDay, scheduleDriver } from "./insight-daily-schedule.fixture.ts";
import { OTHER_PROJECT, PROJECT } from "./insight.fixture.ts";

let installed: InstalledDailyRuns;
let schedule: ReturnType<typeof scheduleDriver>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(onFirstDay("07:00"));
  installed = await installDailyRuns();
  installed.world.lwql.broken.set(COST_QUERY, new LangWatchQLInvalidQueryError());
  schedule = scheduleDriver(installed);
  await schedule.turnOn();
});

afterEach(async () => {
  vi.useRealTimers();
  await installed.stop();
});

const insightsOf = () => installed.app.findInsights({ projectId: PROJECT, userId: MEMBER });
const lastRunOf = async () => (await schedule.settingOf()).lastRun;

describe("given a board with one broken widget", () => {
  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("files its card on a day with no new traces, and asks Langy nothing", async () => {
    installed.world.hasNewTraces = false;
    installed.world.newTraceOrigins = ["langy"];
    installed.world.hasReceivedTraces = false;

    await schedule.runDay({ day: 0 });

    expect(installed.langy.starts).toEqual([]);
    expect(await insightsOf()).toMatchObject([{ title: '"Cost per day" cannot show its data' }]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "filed",
      reason: null,
      filedCount: 1,
      conversationId: null,
    });
  });

  /** @scenario "A board problem's card is its person's, not the team's" */
  it("files its card in the person's own inbox, and not in the team feed", async () => {
    await schedule.runDay({ day: 0 });

    expect(await insightsOf()).toMatchObject([{ title: '"Cost per day" cannot show its data' }]);
    for (const userId of [MEMBER, OTHER_MEMBER]) {
      expect(await installed.app.findTeamInsights({ projectId: PROJECT, userId })).toEqual([]);
    }
  });

  /** @scenario "The board check's cards are counted however the run ends" */
  it("is recorded as filed when Langy found nothing, and adds to what Langy found", async () => {
    await schedule.runDay({ day: 0 });
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", reason: null, filedCount: 1 });

    installed.world.lwql.broken.set(COST_QUERY, refusal("lwql_unparseable"));
    installed.world.langy.answer = answerWith([finding()]);
    await schedule.runDay({ day: 1 });

    expect(await lastRunOf()).toMatchObject({ outcome: "filed", reason: null, filedCount: 2 });
  });

  /** @scenario "The board check's cards are counted however the run ends" */
  it("keeps a failed or refused run's outcome, and counts the card", async () => {
    installed.world.langy.answer = "I could not read the data.";
    await schedule.runDay({ day: 0 });
    expect(await lastRunOf()).toMatchObject({
      outcome: "failed",
      reason: "bad_output",
      filedCount: 1,
    });

    installed.world.lwql.broken.set(COST_QUERY, refusal("lwql_unparseable"));
    installed.world.langy.startError = refusal("langy_unattended_no_langy_access");
    await schedule.runDay({ day: 1 });
    expect(await lastRunOf()).toMatchObject({
      outcome: "skipped",
      reason: "langy_off",
      filedCount: 1,
    });
  });

  /** @scenario "The board check's cards are counted however the run ends" */
  it("counts the card when the person lost access while Langy read", async () => {
    installed.world.langy.settle = async () => {
      installed.world.readers.delete(MEMBER);
      return {
        kind: "settled",
        settlement: {
          succeeded: true,
          outcome: "completed",
          text: "",
          messageId: "message-1",
          parts: stampedParts(answerWith([])),
          error: null,
        },
      };
    };

    await schedule.runDay({ day: 0 });

    expect((await installed.outcomesOf()).at(-1)).toMatchObject({
      outcome: "skipped",
      reason: "no_access",
    });
    installed.world.readers.add(MEMBER);
    expect(await lastRunOf()).toMatchObject({ filedCount: 1 });
  });

  describe("when the attempt that filed its card then died", () => {
    const payloadOfDeadAttempt = async (): Promise<unknown> => {
      installed.world.langy.startError = new Error("pod lost");
      await expect(schedule.runDay({ day: 0 })).rejects.toThrow("pod lost");
      return (await installed.intentsOf()).at(-1)?.payload;
    };

    /** @scenario "A retry counts the cards an earlier attempt filed" */
    it("counts the card when the retry is refused, since the person lost access", async () => {
      const payload = await payloadOfDeadAttempt();
      installed.world.readers.delete(MEMBER);
      await installed.carryOut(payload, { attempt: 2 });
      installed.world.readers.add(MEMBER);

      expect(await lastRunOf()).toMatchObject({
        outcome: "skipped",
        reason: "no_access",
        filedCount: 1,
      });
    });

    /** @scenario "A retry counts the cards an earlier attempt filed" */
    it("counts the card when the retry's board check cannot read the actions flag", async () => {
      const payload = await payloadOfDeadAttempt();
      Object.defineProperty(installed.world, "actionsOn", {
        get: () => {
          throw new Error("the flags are down");
        },
      });
      await expect(
        installed.carryOut(payload, { attempt: INSIGHT_DAILY_RUN_MAX_ATTEMPTS }),
      ).rejects.toThrow("the flags are down");

      expect(await lastRunOf()).toMatchObject({
        outcome: "failed",
        reason: "error",
        filedCount: 1,
      });
    });
  });

  /** @scenario "Langy is not told of the board check's cards" */
  it("leaves the card out of the brief, and renews it for no finding", async () => {
    await schedule.runDay({ day: 0 });
    const [card] = await insightsOf();
    installed.world.langy.answer = answerWith([finding({ renews: card?.id })]);

    await schedule.runDay({ day: 1 });

    expect(installed.langy.starts).toHaveLength(2);
    for (const { text } of installed.langy.starts) {
      expect(text).not.toContain("cannot show its data");
      expect(text).not.toContain("board-check");
    }
    const after = await insightsOf();
    expect(after.find(({ id }) => id === card?.id)).toMatchObject({
      body: card?.body,
      renewedAt: null,
    });
  });
});

describe("given a board with one empty widget that reads an attribute no trace has", () => {
  beforeEach(() => {
    installed.world.lwql.broken.clear();
    installed.world.lwql.unseen.set(COST_QUERY, ["user.plan"]);
  });

  /** @scenario "An empty widget that reads an attribute no trace has gets a card" */
  it("files its card and still asks Langy", async () => {
    await schedule.runDay({ day: 0 });

    expect(installed.langy.starts).toHaveLength(1);
    const [card, ...rest] = await insightsOf();
    expect(rest).toEqual([]);
    expect(card?.body).toContain('the attribute "user.plan"');
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", reason: null, filedCount: 1 });
  });

  /** @scenario "The board check's cards are counted however the run ends" */
  it("counts the card of a run that then fails or is skipped", async () => {
    installed.world.langy.answer = "I could not read the data.";
    await schedule.runDay({ day: 0 });
    expect(await lastRunOf()).toMatchObject({ outcome: "failed", filedCount: 1 });

    installed.world.lwql.unseen.clear();
    installed.world.lwql.unseen.set(ERRORS_QUERY, ["error.kind"]);
    installed.world.langy.startError = refusal("langy_unattended_no_langy_access");
    await schedule.runDay({ day: 1 });
    expect(await lastRunOf()).toMatchObject({ outcome: "skipped", filedCount: 1 });
  });
});

describe("given a board whose only widget lacks its data, in a project whose only new traces are a chat with Langy", () => {
  const boardOf = (sql: string) => {
    installed.world.newTraceOrigins = ["langy"];
    installed.world.boards.set(BOARD.id, {
      name: "Costs",
      widgets: [{ id: "widget-only", name: "Total", queries: [sql] }],
    });
  };
  const expectOneCardSaying = async (words: string) => {
    const [card, ...rest] = await insightsOf();
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ title: '"Total" cannot show its data' });
    expect(card?.body).toContain(words);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", reason: null, filedCount: 1 });
  };

  /** @scenario "A board's only widget that lacks its data gets a card" */
  it("files a card when the widget asks for a column that does not exist", async () => {
    const sql = "SELECT sum(TotalCots) AS total FROM traces";
    boardOf(sql);
    installed.world.lwql.broken.set(
      sql,
      new LangWatchQLUnknownIdentifierError({ identifier: "TotalCots" }),
    );

    await schedule.runDay({ day: 0 });

    await expectOneCardSaying('a field named "TotalCots", which does not exist');
  });

  // Analytics' unseen-attributes tests pin that each statement names its missing attribute.
  const TOTAL = { name: "total", type: "Float64" };
  const BUCKET = { name: "bucket", type: "DateTime" };

  /** @scenario "A board's only widget that lacks its data gets a card" */
  it.each([
    {
      shape: "shows only a missing attribute's value",
      sql: "SELECT sum(toFloat64OrZero(Attributes['x'])) AS total FROM traces",
      answer: { columns: [TOTAL], rows: [{ total: 0 }] },
    },
    {
      shape: "shows only a missing attribute's value over time",
      sql: "SELECT toStartOfHour(OccurredAt) AS bucket, sum(toFloat64OrZero(Attributes['x'])) AS total FROM traces GROUP BY bucket",
      answer: { columns: [BUCKET, TOTAL], rows: [{ bucket: "2026-10-09 09:00:00", total: 0 }] },
    },
    {
      shape: "requires a missing attribute in its filter",
      sql: "SELECT TraceId, TotalCost FROM traces WHERE Attributes['x'] = 'pro'",
      answer: { columns: [], rows: [] },
    },
  ])("files a card when the widget $shape", async ({ sql, answer }) => {
    boardOf(sql);
    installed.world.lwql.answers.set(sql, answer);
    installed.world.lwql.unseen.set(sql, ["x"]);

    await schedule.runDay({ day: 0 });

    await expectOneCardSaying('the attribute "x", which no trace has had in the last 30 days');
  });
});

describe("given a board whose only widget comes back empty, in a project that stopped sending traces", () => {
  beforeEach(() => {
    // Off, no trace of any origin arrives in the window, Langy's included.
    installed.world.hasNewTraces = false;
    installed.world.hasReceivedTraces = true;
    installed.world.boards.set(BOARD.id, {
      name: "Costs",
      widgets: [
        { id: "widget-only", name: "Total", queries: ["SELECT TraceId, TotalCost FROM traces"] },
      ],
    });
  });

  /** @scenario "A project that stopped sending traces gets one card for the board" */
  /** @scenario "A board problem is not filed again while its card is open" */
  it("files one card for the board, and nothing more the next day while it is open", async () => {
    const theCard = {
      findingKey: "board-check:no-traffic",
      title: "This project has no new traces",
      board: { id: BOARD.id, widget: null },
    };

    await schedule.runDay({ day: 0 });

    expect(await insightsOf()).toMatchObject([theCard]);
    expect(await lastRunOf()).toMatchObject({ outcome: "filed", reason: null, filedCount: 1 });

    await schedule.runDay({ day: 1 });

    expect(await insightsOf()).toMatchObject([theCard]);
    expect(await lastRunOf()).toMatchObject({
      outcome: "nothing",
      reason: "no_new_traces",
      filedCount: 0,
    });
    expect(installed.langy.starts).toEqual([]);
  });
});

describe("given a board whose Data from is another project", () => {
  const sql = "SELECT TraceId, TotalCost FROM traces WHERE Attributes['x'] = 'pro'";

  beforeEach(() => {
    installed.world.boards.set(BOARD.id, {
      name: "Costs",
      widgets: [{ id: "widget-only", name: "Total", queries: [sql] }],
      dataFrom: { kind: "project", projectId: OTHER_PROJECT },
    });
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("files nothing for an attribute only the run's own project lacks, nor for its silence", async () => {
    installed.world.lwql.unseen.set(sql, ["x"]);

    await schedule.runDay({ day: 0 });

    expect(installed.langy.starts).toHaveLength(1);
    expect(await lastRunOf()).toMatchObject({ outcome: "nothing", filedCount: 0 });

    installed.world.hasNewTraces = false;
    await schedule.runDay({ day: 1 });

    expect(await insightsOf()).toEqual([]);
    expect(await lastRunOf()).toMatchObject({ outcome: "nothing", filedCount: 0 });
  });
});
