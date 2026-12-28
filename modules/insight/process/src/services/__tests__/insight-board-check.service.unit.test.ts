/**
 * @vitest-environment node
 * The board check over scripted peers: which queries it runs, when it stops, and what it files.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import {
  type AnalyticsApi,
  type LangWatchQLExecuteInput,
  LangWatchQLInvalidQueryError,
  type LangWatchQLQueryResult,
  LangWatchQLUnknownIdentifierError,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
import type { InsightEntry, InsightFiledEventData } from "@langwatch/insight-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { InsightRepository } from "../../repositories/insight.repository.ts";
import { type BoardCheckInput, InsightBoardCheckService } from "../insight-board-check.service.ts";
import type { InsightCommandsService } from "../insight-commands.service.ts";
import type { InsightRolloutService } from "../insight-rollout.service.ts";

const DAY_MS = 86_400_000;
const SLOT = Date.UTC(2026, 9, 10, 9, 37);
const WINDOW = { start: Date.UTC(2026, 9, 9), end: Date.UTC(2026, 9, 10) };
const RUN = {
  projectId: "project-1",
  userId: "user-1",
  scheduleId: "schedule-1",
  runId: "run-1",
  slot: SLOT,
  board: { kind: "dashboard", id: "dashboard-1", name: "Costs" },
} as const;

type Widget = BoardCheckInput["gate"]["widgets"][number];
type Filed = InsightFiledEventData & { tenantId: string; occurredAt: number };

class Refusal extends HandledError {}
const refusal = (code: string) => new Refusal(code, `refused: ${code}`, { httpStatus: 429 });

const widget = (id: string, queries: Widget["queries"] = [{ sql: `SELECT ${id}` }]): Widget => ({
  id,
  name: `Name of ${id}`,
  queries,
});

/** What the feed reads once a filed card is folded. */
const storedAs = (filed: Filed, overrides: Partial<InsightEntry> = {}): InsightEntry => ({
  id: filed.insightId,
  title: filed.title,
  body: filed.body,
  tone: filed.tone,
  topic: filed.topic,
  validDays: filed.validDays,
  lwql: null,
  replay: null,
  source: null,
  turnSource: filed.turnSource,
  board: filed.board,
  filedVia: "run",
  audience: filed.audience,
  ownerUserId: filed.ownerUserId,
  filedByUserId: null,
  findingKey: filed.findingKey,
  actions: [],
  draft: null,
  filedAt: filed.occurredAt,
  renewedAt: null,
  seenAt: null,
  archivedAt: null,
  keptAt: null,
  postponedUntil: null,
  ...overrides,
});

function harness({
  failures = {},
  hasTraffic = true,
  judged = [],
  results = {},
  unseen = {},
  entries = [],
  analytics = {},
}: {
  /** What each statement is refused with; any other runs and answers no rows. */
  failures?: Record<string, Error>;
  hasTraffic?: boolean;
  judged?: string[];
  /** What each statement answers; any other answers no rows. */
  results?: Record<string, Pick<LangWatchQLQueryResult, "columns" | "rows">>;
  /** The attributes each statement reads that no trace has; any other reads none. */
  unseen?: Record<string, string[]>;
  entries?: InsightEntry[];
  analytics?: Partial<AnalyticsApi>;
} = {}) {
  const ran: LangWatchQLExecuteInput[] = [];
  const filed: Filed[] = [];
  const attributeAsks: { projectId: string; sql: string; since: string }[] = [];
  const service = InsightBoardCheckService.create({
    analytics: createApiFixture<AnalyticsApi>({
      findLastOccurredAt: async ({ since }) => (hasTraffic ? [since] : []),
      resolveRunCaller: async ({ projectId }) => ({
        project: { id: projectId, lwqlKey: "" },
        protections: { catalogue: { permissions: ["analytics:view"] } },
      }),
      mightJudgeLangWatchQL: ({ sql }) => judged.includes(sql),
      executeLangWatchQL: async (input) => {
        ran.push(input);
        const failure = failures[input.sql];
        if (failure) throw failure;
        return {
          columns: [],
          rows: [],
          statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
          diagnostics: [],
          followsTimeWindow: true,
          followsGranularity: true,
          ...results[input.sql],
        };
      },
      findLangWatchQLUnseenAttributes: async ({ projectId, sql, since }) => {
        attributeAsks.push({ projectId, sql, since: since.toString() });
        return unseen[sql] ?? [];
      },
      ...analytics,
    }),
    insights: createApiFixture<Pick<InsightRepository, "findForReader">>({
      findForReader: async () => entries,
    }),
    commands: createApiFixture<Pick<InsightCommandsService, "fileInsight">>({
      fileInsight: async (input) => void filed.push(input),
    }),
    rollout: createApiFixture<Pick<InsightRolloutService, "isActionsEnabled">>({
      isActionsEnabled: async () => true,
    }),
    deadlineMs: 50,
  });
  /** How many cards the check answers that the run filed. */
  const check = async ({
    widgets = [widget("one")],
    hasReceivedTraces = true,
    readsOwnProjectOnly = true,
    ...overrides
  }: Partial<BoardCheckInput> & {
    widgets?: Widget[];
    hasReceivedTraces?: boolean;
    readsOwnProjectOnly?: boolean;
  } = {}) => {
    const filedIds = await service.check({
      run: RUN,
      gate: {
        ok: true,
        board: { id: RUN.board.id, name: RUN.board.name },
        widgets,
        hasReceivedTraces,
        readsOwnProjectOnly,
      },
      window: WINDOW,
      hasNewTraces: hasTraffic,
      mayFile: async () => true,
      ...overrides,
    });
    return filedIds.length;
  };
  return { check, ran, filed, attributeAsks };
}

const BROKEN_ONE = { "SELECT one": new LangWatchQLInvalidQueryError() };

describe("given a widget whose query is broken", () => {
  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("files one card on the widget, with no Langy answer behind it", async () => {
    const { check, filed } = harness({ failures: BROKEN_ONE });

    expect(await check({ widgets: [widget("one"), widget("two")] })).toBe(1);
    expect(filed).toEqual([
      expect.objectContaining({
        tenantId: "project-1",
        occurredAt: SLOT,
        findingKey: "board-check:widget:one:rejected",
        board: {
          id: "dashboard-1",
          name: "Costs",
          widget: { id: "one", name: "Name of one" },
        },
        source: null,
        lwql: null,
        replay: null,
        draft: null,
        actions: [],
        filedVia: "run",
        audience: "person",
        ownerUserId: "user-1",
        filedByUserId: null,
        turnSource: null,
      }),
    ]);
  });

  /** @scenario "A query refused for something it lacks gets a card that says what to add" */
  it("says what a refused query lacks, on the card's old key, so an open one stays alone", async () => {
    const refused = new Refusal("lwql_not_permitted", "refused", {
      httpStatus: 400,
      meta: { violations: [{ code: "TIME_RANGE_REQUIRED" }] },
    });
    const first = harness({ failures: { "SELECT one": refused } });

    expect(await first.check()).toBe(1);
    expect(first.filed).toMatchObject([
      {
        findingKey: "board-check:widget:one:not-allowed",
        body: expect.stringContaining("Its query needs a time range."),
      },
    ]);

    const later = harness({
      failures: { "SELECT one": refused },
      entries: first.filed.map((one) => storedAs(one, { filedAt: SLOT - DAY_MS })),
    });
    expect(await later.check({ run: { ...RUN, runId: "run-2" } })).toBe(0);
  });

  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("stops at the widget's first broken query", async () => {
    const { check, ran, filed } = harness({ failures: BROKEN_ONE });

    await check({ widgets: [widget("one", [{ sql: "SELECT one" }, { sql: "SELECT more" }])] });

    expect(ran.map(({ sql }) => sql)).toEqual(["SELECT one"]);
    expect(filed).toHaveLength(1);
  });

  /** @scenario "A repeat of the same run files the same card" */
  it("files the same id when the run is carried out again before its card is read", async () => {
    const first = harness({ failures: BROKEN_ONE });
    await first.check();
    const again = harness({ failures: BROKEN_ONE });

    expect(await again.check()).toBe(1);
    expect(again.filed.map(({ insightId }) => insightId)).toEqual(
      first.filed.map(({ insightId }) => insightId),
    );
  });

  /** @scenario "A repeat of the same run files the same card" */
  it.each([
    ["open", null],
    ["done", SLOT + 1_000],
  ])("files nothing over its own %s card, and still counts it", async (_state, archivedAt) => {
    const first = harness({ failures: BROKEN_ONE });
    await first.check();
    const again = harness({
      failures: BROKEN_ONE,
      entries: first.filed.map((one) => storedAs(one, { archivedAt })),
    });

    expect(await again.check()).toBe(1);
    expect(again.filed).toEqual([]);
  });

  /** @scenario "A repeat of the same run files the same card" */
  it("still counts the card when the repeat cannot run the query again", async () => {
    const first = harness({ failures: BROKEN_ONE });
    await first.check();
    const again = harness({
      failures: { "SELECT one": refusal("lwql_rate_limited") },
      entries: first.filed.map((one) => storedAs(one)),
    });

    expect(await again.check()).toBe(1);
    expect(again.filed).toEqual([]);
  });

  /** @scenario "A run that was handed on files no board problem" */
  it("files nothing for a run that is no longer its schedule's", async () => {
    const { check, filed } = harness({ failures: BROKEN_ONE });

    expect(await check({ mayFile: async () => false })).toBe(0);
    expect(filed).toEqual([]);
  });

  /** @scenario "A board problem is not filed again while its card is open" */
  it("files nothing while the card is open, and again once it is done or expired", async () => {
    const first = harness({ failures: BROKEN_ONE });
    await first.check();
    const laterWith = async (overrides: Partial<InsightEntry>) => {
      const later = harness({
        failures: BROKEN_ONE,
        entries: first.filed.map((one) => storedAs(one, { filedAt: SLOT - DAY_MS, ...overrides })),
      });
      return later.check({ run: { ...RUN, runId: "run-2" } });
    };

    expect(await laterWith({})).toBe(0);
    expect(await laterWith({ filedAt: SLOT + DAY_MS })).toBe(0);
    expect(await laterWith({ archivedAt: SLOT - 1_000 })).toBe(1);
    expect(await laterWith({ filedAt: SLOT - 8 * DAY_MS })).toBe(1);
  });
});

describe("given a run that is carried out again and finds other widgets broken", () => {
  const attempt = ({ broken, entries = [] }: { broken: string[]; entries?: InsightEntry[] }) => {
    const failures = Object.fromEntries(
      broken.map((id) => [`SELECT ${id}`, new LangWatchQLInvalidQueryError()]),
    );
    const { check, filed } = harness({ failures, entries });
    return { filed, check: () => check({ widgets: ["a", "b", "c", "d"].map((id) => widget(id)) }) };
  };

  /** @scenario "A repeat that finds other widgets broken files no problem twice" */
  it("files only the one its first attempt did not, and counts all four", async () => {
    const first = attempt({ broken: ["a", "b", "c"] });
    expect(await first.check()).toBe(3);

    const again = attempt({
      broken: ["a", "b", "c", "d"],
      entries: first.filed.map((one) => storedAs(one)),
    });

    expect(await again.check()).toBe(4);
    expect(again.filed.map(({ findingKey }) => findingKey)).toEqual([
      "board-check:widget:d:rejected",
    ]);
  });

  /** @scenario "A repeat that finds other widgets broken files no problem twice" */
  it("files no widget's card after its first attempt filed the one for many", async () => {
    const first = attempt({ broken: ["a", "b", "c", "d"] });
    expect(await first.check()).toBe(1);

    const again = attempt({
      broken: ["a", "b", "c"],
      entries: first.filed.map((one) => storedAs(one)),
    });

    expect(await again.check()).toBe(1);
    expect(again.filed).toEqual([]);
  });
});

describe("given more than three broken widgets", () => {
  /** @scenario "Many broken widgets get one card" */
  it("files one card for the board", async () => {
    const ids = ["one", "two", "three", "four"];
    const failures = Object.fromEntries(
      ids.map((id) => [`SELECT ${id}`, new LangWatchQLInvalidQueryError()]),
    );
    const { check, filed } = harness({ failures });

    expect(await check({ widgets: ids.map((id) => widget(id)) })).toBe(1);
    expect(filed).toMatchObject([{ findingKey: "board-check:widgets", board: { widget: null } }]);
  });
});

describe("how a query is run", () => {
  it("runs over the run's window as the person, with the query's own defaults and scope", async () => {
    const { check, ran } = harness();
    const query = {
      sql: "SELECT one",
      parameters: [{ name: "model", type: "string" as const, default: "large" }],
      sources: ["langy" as const],
      projects: ["project-2"],
    };

    await check({ widgets: [widget("one", [query])] });

    expect(ran).toEqual([
      expect.objectContaining({
        sql: "SELECT one",
        parameters: { model: "large" },
        timeWindow: { start: "2026-10-09T00:00:00Z", end: "2026-10-10T00:00:00Z" },
        granularitySeconds: 3_600,
        sources: ["langy"],
        projects: ["project-2"],
        userId: "user-1",
        rateBudget: "insight_board_check",
        telemetry: { caller: "insight_run", dashboardId: "dashboard-1", widgetId: "one" },
      }),
    ]);
  });

  /** @scenario "The check takes nothing from the limit Langy and members share" */
  it("runs every query of a whole board on its own budget, none on the project's limit", async () => {
    const { check, ran } = harness({
      failures: { ...BROKEN_ONE, "SELECT two": new Error("socket hang up") },
    });
    const several = [
      { sql: "SELECT a" },
      { sql: "SELECT b", projects: ["project-1", "project-2"] },
    ];

    await check({ widgets: [widget("one"), widget("two"), widget("three", several)] });

    expect(ran.map(({ sql, rateBudget }) => [sql, rateBudget])).toEqual(
      ["SELECT one", "SELECT two", "SELECT a", "SELECT b"].map((sql) => [
        sql,
        "insight_board_check",
      ]),
    );
  });

  /** @scenario "A query the check cannot or must not run is left alone" */
  it("runs neither a judged query nor one that needs a value passed", async () => {
    const { check, ran } = harness({ judged: ["SELECT judged"] });
    const needsValue = {
      sql: "SELECT value",
      parameters: [{ name: "model", type: "string" as const }],
    };

    expect(await check({ widgets: [widget("judged"), widget("value", [needsValue])] })).toBe(0);
    expect(ran).toEqual([]);
  });

  /** @scenario "The check stops at its own query limit" */
  it("stops at the first rate limit and files what it had found", async () => {
    const { check, ran, filed } = harness({
      failures: { ...BROKEN_ONE, "SELECT two": refusal("lwql_rate_limited") },
    });

    expect(await check({ widgets: ["one", "two", "three"].map((id) => widget(id)) })).toBe(1);
    expect(ran.map(({ sql }) => sql)).toEqual(["SELECT one", "SELECT two"]);
    expect(filed).toHaveLength(1);
  });

  /** @scenario "Only a broken query is a broken widget" */
  it("goes on past a failure that is not the query's, and files nothing for it", async () => {
    const { check, ran } = harness({ failures: { "SELECT one": new Error("socket hang up") } });

    expect(await check({ widgets: [widget("one"), widget("two")] })).toBe(0);
    expect(ran).toHaveLength(2);
  });
});

describe("given a query that fails with its parameters' default values", () => {
  const withDefault = {
    sql: "SELECT one",
    parameters: [{ name: "day", type: "string" as const, default: "" }],
  };

  /** @scenario "A query that fails with a default value is no broken widget" */
  it("files nothing when it failed as it ran, and goes on", async () => {
    const { check, ran, filed } = harness({ failures: BROKEN_ONE });

    expect(await check({ widgets: [widget("one", [withDefault]), widget("two")] })).toBe(0);
    expect(ran).toHaveLength(2);
    expect(filed).toEqual([]);
  });

  /** @scenario "A query that fails with a default value is no broken widget" */
  it("still files when the query's own text is what is wrong", async () => {
    const { check, filed } = harness({
      failures: {
        "SELECT one": new LangWatchQLUnknownIdentifierError({ identifier: "TotalCots" }),
      },
    });

    expect(await check({ widgets: [widget("one", [withDefault])] })).toBe(1);
    expect(filed).toMatchObject([{ findingKey: "board-check:widget:one:unknown-field" }]);
  });

  /** @scenario "A query that fails with a default value is no broken widget" */
  it.each([
    [
      "not-allowed",
      new Refusal("lwql_not_permitted", "refused", {
        httpStatus: 400,
        meta: { violations: [{ code: "FUNCTION_NOT_ALLOWED" }] },
      }),
    ],
    ["name-taken", refusal("lwql_view_shadowed")],
  ])("still files what no value can cause: %s", async (reason, failure) => {
    const { check, filed } = harness({ failures: { "SELECT one": failure } });

    expect(await check({ widgets: [widget("one", [withDefault])] })).toBe(1);
    expect(filed).toMatchObject([{ findingKey: `board-check:widget:one:${reason}` }]);
  });

  /** @scenario "A query that fails with a default value is no broken widget" */
  it("still files a query with no parameters that failed as it ran", async () => {
    const { check, filed } = harness({ failures: BROKEN_ONE });

    expect(await check({ widgets: [widget("one", [{ sql: "SELECT one", parameters: [] }])] })).toBe(
      1,
    );
    expect(filed).toMatchObject([{ findingKey: "board-check:widget:one:rejected" }]);
  });
});

describe("given a widget whose every query came back empty, on a project with traffic", () => {
  const UNSEEN_ONE = { "SELECT one": ["user.plan"] };

  /** @scenario "An empty widget that reads an attribute no trace has gets a card" */
  it("files one card on the widget, asked over the 30 days before the window's end", async () => {
    const { check, filed, attributeAsks } = harness({ unseen: UNSEEN_ONE });

    expect(await check({ widgets: [widget("one"), widget("two")] })).toBe(1);
    expect(filed).toMatchObject([
      { findingKey: "board-check:widget:one:missing-attribute", board: { widget: { id: "one" } } },
    ]);
    expect(attributeAsks[0]).toEqual({
      projectId: "project-1",
      sql: "SELECT one",
      since: "2026-09-10T00:00:00Z",
    });
  });

  /** @scenario "An empty widget that reads an attribute no trace has gets a card" */
  it("names what any of its queries misses, once", async () => {
    const { check, filed } = harness({
      unseen: { "SELECT one": ["user.plan"], "SELECT more": ["user.plan", "user.team"] },
    });

    await check({ widgets: [widget("one", [{ sql: "SELECT one" }, { sql: "SELECT more" }])] });

    expect(filed).toHaveLength(1);
    expect(filed[0]?.body).toContain('the attributes "user.plan" and "user.team",');
  });

  describe("when a query ran on its parameters' default values", () => {
    const onDefault = (sql: string) => ({
      sql,
      parameters: [{ name: "user", type: "string" as const, default: "" }],
    });

    /** @scenario "A query that is empty with a default value does not prove its widget empty" */
    it.each([
      ["first", [onDefault("SELECT more"), { sql: "SELECT one" }]],
      ["last", [{ sql: "SELECT one" }, onDefault("SELECT more")]],
    ])("files nothing when only its default explains it, asked %s", async (_at, queries) => {
      const { check, ran, filed } = harness({ unseen: UNSEEN_ONE });

      expect(await check({ widgets: [widget("one", queries)] })).toBe(0);
      expect(ran).toHaveLength(2);
      expect(filed).toEqual([]);
    });

    /** @scenario "A query that is empty with a default value does not prove its widget empty" */
    it("still files when a missing attribute empties that query itself", async () => {
      const { check, filed } = harness({ unseen: UNSEEN_ONE });

      expect(await check({ widgets: [widget("one", [onDefault("SELECT one")])] })).toBe(1);
      expect(filed).toMatchObject([{ findingKey: "board-check:widget:one:missing-attribute" }]);
    });

    /** @scenario "A query that is empty with a default value does not prove its widget empty" */
    it("still files beside an empty query with no parameters", async () => {
      const { check, filed } = harness({ unseen: UNSEEN_ONE });
      const queries = [onDefault("SELECT one"), { sql: "SELECT more" }];

      expect(await check({ widgets: [widget("one", queries)] })).toBe(1);
      expect(filed).toHaveLength(1);
    });
  });

  /** @scenario "An empty widget alone gets no card" */
  it("files nothing when every attribute it reads is there", async () => {
    const { check, filed, attributeAsks } = harness();

    expect(await check()).toBe(0);
    expect(attributeAsks).toHaveLength(1);
    expect(filed).toEqual([]);
  });

  /** @scenario "An empty widget is not asked about when it proves nothing" */
  it("never asks on a project with no new traces", async () => {
    const { check, attributeAsks } = harness({ hasTraffic: false, unseen: UNSEEN_ONE });

    await check();

    expect(attributeAsks).toEqual([]);
  });

  /** @scenario "An empty widget is not asked about when it proves nothing" */
  it.each([
    ["failed", harness({ unseen: UNSEEN_ONE, failures: { "SELECT more": new Error("reset") } })],
    ["was skipped", harness({ unseen: UNSEEN_ONE, judged: ["SELECT more"] })],
    [
      "answered data",
      harness({
        unseen: UNSEEN_ONE,
        results: {
          "SELECT more": { columns: [{ name: "n", type: "UInt64" }], rows: [{ n: "4" }] },
        },
      }),
    ],
  ])("never asks when another of its queries %s", async (_why, { check, attributeAsks }) => {
    const queries = [{ sql: "SELECT one" }, { sql: "SELECT more" }];

    expect(await check({ widgets: [widget("one", queries)] })).toBe(0);
    expect(attributeAsks).toEqual([]);
  });

  /** @scenario "An empty widget is not asked about when it proves nothing" */
  it("never asks for a widget that reads another project", async () => {
    const { check, attributeAsks } = harness({ unseen: UNSEEN_ONE });
    const queries = [{ sql: "SELECT one", projects: ["project-1", "project-2"] }];

    expect(await check({ widgets: [widget("one", queries)] })).toBe(0);
    expect(attributeAsks).toEqual([]);
  });

  /** @scenario "Many broken widgets get one card" */
  it("counts towards the one card for many, beside broken queries", async () => {
    const { check, filed } = harness({
      failures: BROKEN_ONE,
      unseen: { "SELECT two": ["a"], "SELECT three": ["b"], "SELECT four": ["c"] },
    });

    expect(await check({ widgets: ["one", "two", "three", "four"].map((id) => widget(id)) })).toBe(
      1,
    );
    expect(filed).toMatchObject([{ findingKey: "board-check:widgets" }]);
  });

  /** @scenario "A board check that fails or takes too long never fails the run" */
  it("files nothing for it when the attributes cannot be read, and goes on", async () => {
    const { check, filed } = harness({
      failures: { "SELECT two": new LangWatchQLInvalidQueryError() },
      analytics: {
        findLangWatchQLUnseenAttributes: async () => {
          throw new Error("no store");
        },
      },
    });

    expect(await check({ widgets: [widget("one"), widget("two")] })).toBe(1);
    expect(filed).toMatchObject([{ findingKey: "board-check:widget:two:rejected" }]);
  });

  /** @scenario "A board check that fails or takes too long never fails the run" */
  it("stops when the attributes never come", async () => {
    const { check, ran } = harness({
      analytics: { findLangWatchQLUnseenAttributes: () => new Promise(() => undefined) },
    });

    expect(await check({ widgets: [widget("one"), widget("two")] })).toBe(0);
    expect(ran).toHaveLength(1);
  });
});

describe("given no trace arrived in the window", () => {
  const eight = Array.from({ length: 8 }, (_, at) => widget(`w${at}`));

  /** @scenario "A project that stopped sending traces gets one card for the board" */
  it("files one card for a board of eight widgets", async () => {
    const { check, filed } = harness({ hasTraffic: false });

    expect(await check({ widgets: eight })).toBe(1);
    expect(filed).toMatchObject([
      { findingKey: "board-check:no-traffic", board: { id: "dashboard-1", widget: null } },
    ]);
  });

  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("still files a broken widget's own card", async () => {
    const { check, filed } = harness({ hasTraffic: false, failures: BROKEN_ONE });

    expect(await check()).toBe(2);
    expect(filed).toHaveLength(2);
  });

  /** @scenario "A project that stopped sending traces gets one card for the board" */
  it("files none for a project that never took a trace, or that took only a run's", async () => {
    const never = harness({ hasTraffic: false });
    const runsOnly = harness();

    expect(await never.check({ hasReceivedTraces: false })).toBe(0);
    expect(await runsOnly.check({ hasNewTraces: false })).toBe(0);
  });

  /** @scenario "A project that stopped sending traces gets one card for the board" */
  it.each([
    ["its one widget names another project", [["project-2"]]],
    ["one widget of several names another project", [undefined, ["project-1", "project-2"]]],
    ["a widget's list of projects is empty", [[]]],
  ])("files none when %s", async (_why, named) => {
    const { check, filed } = harness({ hasTraffic: false });
    const widgets = named.map((projects, at) =>
      widget(`w${at}`, [{ sql: `SELECT w${at}`, projects }]),
    );

    expect(await check({ widgets })).toBe(0);
    expect(filed).toEqual([]);
  });

  /** @scenario "A project that stopped sending traces gets one card for the board" */
  it("still files the card when a widget names only the run's own project", async () => {
    const { check, filed } = harness({ hasTraffic: false });
    const queries = [{ sql: "SELECT one", projects: ["project-1"] }];

    expect(await check({ widgets: [widget("one", queries)] })).toBe(1);
    expect(filed).toMatchObject([{ findingKey: "board-check:no-traffic" }]);
  });
});

describe("given a board that does not read only the run's own project", () => {
  const ELSEWHERE = { readsOwnProjectOnly: false };

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("never asks about an empty widget's attributes, and files nothing", async () => {
    const { check, filed, attributeAsks } = harness({ unseen: { "SELECT one": ["user.plan"] } });

    expect(await check(ELSEWHERE)).toBe(0);
    expect(attributeAsks).toEqual([]);
    expect(filed).toEqual([]);
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("files nothing when the run's own project took no trace", async () => {
    const { check, filed } = harness({ hasTraffic: false });

    expect(await check(ELSEWHERE)).toBe(0);
    expect(filed).toEqual([]);
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("files nothing for a query that failed as it ran", async () => {
    const { check, ran, filed } = harness({ failures: BROKEN_ONE });

    expect(await check(ELSEWHERE)).toBe(0);
    expect(ran).toHaveLength(1);
    expect(filed).toEqual([]);
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it.each([
    ["unknown-field", new LangWatchQLUnknownIdentifierError({ identifier: "TotalCots" })],
    ["unreadable", refusal("lwql_unparseable")],
  ])("still files a query whose own text is broken: %s", async (reason, failure) => {
    const { check, filed } = harness({ failures: { "SELECT one": failure } });

    expect(await check(ELSEWHERE)).toBe(1);
    expect(filed).toMatchObject([{ findingKey: `board-check:widget:one:${reason}` }]);
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("still finds the broken text of a later query, past one that failed as it ran", async () => {
    const { check, filed } = harness({
      failures: { ...BROKEN_ONE, "SELECT more": refusal("lwql_unparseable") },
    });
    const queries = [{ sql: "SELECT one" }, { sql: "SELECT more" }];

    expect(await check({ ...ELSEWHERE, widgets: [widget("one", queries)] })).toBe(1);
    expect(filed).toMatchObject([{ findingKey: "board-check:widget:one:unreadable" }]);
  });
});

describe("given the check itself fails", () => {
  /** @scenario "A board check that fails or takes too long never fails the run" */
  it("answers that nothing was filed", async () => {
    const { check } = harness({
      hasTraffic: false,
      analytics: {
        findLastOccurredAt: async () => {
          throw new Error("no store");
        },
        resolveRunCaller: async () => {
          throw new Error("no caller");
        },
      },
    });

    expect(await check()).toBe(0);
  });

  /** @scenario "A board check that fails or takes too long never fails the run" */
  it("gives up on a query that never answers, and runs no other", async () => {
    let runs = 0;
    const { check } = harness({
      analytics: {
        executeLangWatchQL: () => {
          runs += 1;
          return new Promise(() => undefined);
        },
      },
    });

    expect(await check({ widgets: [widget("one"), widget("two")] })).toBe(0);
    expect(runs).toBe(1);
  });
});
