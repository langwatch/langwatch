/**
 * @vitest-environment node
 * Which failures mean a broken widget, and what each card says.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import {
  LangWatchQLInvalidQueryError,
  LangWatchQLUnknownIdentifierError,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  INSIGHT_DAILY_RUN_LEASE_MS,
  INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS,
} from "@langwatch/insight-contract";
import { describe, expect, it } from "vitest";

import {
  boardCheckCards,
  type BrokenWidget,
  INSIGHT_BOARD_CHECK_MAX_MS,
  isBoardCheckCard,
  isEmptyResult,
  missingAttributeFault,
  readQueryFailure,
} from "../insight-board-check.rules.ts";

class Refusal extends HandledError {}

const refusal = ({ code, meta }: { code: string; meta?: Record<string, unknown> | undefined }) =>
  new Refusal(code, `refused: ${code}`, { httpStatus: 400, ...(meta ? { meta } : {}) });

/** The fault read from a failure; undefined when the query is not to blame. */
const faultIn = (error: unknown) => {
  const failure = readQueryFailure(error);
  return failure.isBroken ? failure.fault : undefined;
};

const brokenWidgets = (count: number): BrokenWidget[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `widget-${at + 1}`,
    name: `Widget ${at + 1}`,
    fault: { reason: "rejected", words: "Its query fails when it runs." },
  }));

const cardsFor = (overrides: Partial<Parameters<typeof boardCheckCards>[0]> = {}) =>
  boardCheckCards({
    broken: [],
    quietSince: null,
    openKeys: new Set(),
    kind: "dashboard",
    ...overrides,
  });

describe("readQueryFailure", () => {
  /** @scenario "A widget whose query is broken gets a card that says why" */
  it.each([
    "lwql_unparseable",
    "lwql_unknown_identifier",
    "lwql_invalid_query",
    "lwql_reserved_parameter_type",
    "lwql_reserved_parameter_supplied",
    "lwql_granularity_parameter_type",
    "lwql_table_modifier_unsupported",
    "lwql_view_shadowed",
  ])("says in plain words what is wrong with a query refused as %s", (code) => {
    const fault = faultIn(refusal({ code }));

    expect(fault?.words).toMatch(/^Its query .+\.$/);
    expect(fault?.words).not.toMatch(/lwql|clickhouse|_/i);
  });

  /** @scenario "Only a broken query is a broken widget" */
  it.each([
    "lwql_rate_limited",
    "lwql_busy",
    "lwql_unavailable",
    "lwql_timeout",
    "lwql_provisioning_incomplete",
    "lwql_dataset_not_on_server",
    "project_not_found",
    "constructor",
  ])("finds no fault in a query refused as %s", (code) => {
    expect(faultIn(refusal({ code }))).toBeUndefined();
  });

  /** @scenario "Only a broken query is a broken widget" */
  it("finds no fault in an unhandled failure", () => {
    expect(faultIn(new Error("socket hang up"))).toBeUndefined();
  });

  const GATED = { code: "GATED_COLUMN", missingGates: ["cost:view"] };
  const HIDDEN_VIEW = { code: "TABLE_NOT_ALLOWED" };
  const WILDCARD = { code: "WILDCARD_NOT_ALLOWED" };
  const FORBIDDEN = { code: "TABLE_FUNCTION" };

  /** @scenario "A query refused for what its person may not see is no broken widget" */
  it.each([
    ["a field they may not see", { violations: [GATED] }],
    ["a view they may not see", { violations: [HIDDEN_VIEW] }],
    ["every field, when some are withheld", { violations: [WILDCARD] }],
    ["a view and a field they may not see", { violations: [HIDDEN_VIEW, GATED] }],
    ["every field and one they may not see", { violations: [GATED, WILDCARD] }],
    ["no reason", { violations: [] }],
    ["reasons that cannot be read", { violations: [null, "TABLE_FUNCTION", {}, { code: 7 }] }],
    ["reasons that are no list", { violations: "TABLE_FUNCTION" }],
    ["reasons left out", undefined],
  ])("finds no fault in a query refused for %s", (_what, meta) => {
    expect(faultIn(refusal({ code: "lwql_not_permitted", meta }))).toBeUndefined();
  });

  /** @scenario "A query refused for what its person may not see is no broken widget" */
  it.each([
    ["alone", [FORBIDDEN]],
    ["beside a field they may not see", [GATED, FORBIDDEN]],
    ["beside a view they may not see", [HIDDEN_VIEW, FORBIDDEN]],
    ["beside every field", [FORBIDDEN, WILDCARD]],
  ])("still blames a query for what no widget may use, %s", (_where, violations) => {
    const fault = faultIn(refusal({ code: "lwql_not_permitted", meta: { violations } }));

    expect(fault?.reason).toBe("not-allowed");
    expect(fault?.words).toMatch(/^Its query .+\.$/);
  });

  const NO_TIME_RANGE = { code: "TIME_RANGE_REQUIRED", view: "traces" };
  const NO_LIMIT = { code: "LIMIT_REQUIRED_PER_BRANCH" };
  const NEEDS_TIME_RANGE = "Its query needs a time range.";
  const NEEDS_LIMIT = "Each part of its query needs its own row limit.";
  const NOT_ALLOWED = "Its query uses something that widgets are not allowed to use.";

  /** @scenario "A query refused for something it lacks gets a card that says what to add" */
  it.each([
    ["no time range", [NO_TIME_RANGE], NEEDS_TIME_RANGE],
    ["no time range on two views", [NO_TIME_RANGE, NO_TIME_RANGE], NEEDS_TIME_RANGE],
    ["a UNION part with no limit", [NO_LIMIT], NEEDS_LIMIT],
    ["both", [NO_TIME_RANGE, NO_LIMIT], `${NEEDS_TIME_RANGE} ${NEEDS_LIMIT}`],
    ["no time range and a view they may not see", [HIDDEN_VIEW, NO_TIME_RANGE], NEEDS_TIME_RANGE],
    ["no time range and what no widget may use", [NO_TIME_RANGE, FORBIDDEN], NOT_ALLOWED],
    ["what no widget may use and no limit", [FORBIDDEN, NO_LIMIT], NOT_ALLOWED],
  ])("says what to add to a query refused for %s, under one reason", (_, violations, words) => {
    expect(faultIn(refusal({ code: "lwql_not_permitted", meta: { violations } }))).toEqual({
      reason: "not-allowed",
      words,
    });
  });

  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("does not guess why a query failed when it ran", () => {
    expect(faultIn(new LangWatchQLInvalidQueryError())).toEqual({
      reason: "rejected",
      words: "Its query fails when it runs.",
    });
  });

  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("names the unknown field when it could be read", () => {
    expect(faultIn(new LangWatchQLUnknownIdentifierError({ identifier: "TotalCots" }))?.words).toBe(
      'Its query asks for a field named "TotalCots", which does not exist.',
    );
    expect(faultIn(new LangWatchQLUnknownIdentifierError({ identifier: undefined }))?.words).toBe(
      "Its query asks for a field that does not exist.",
    );
    expect(faultIn(new LangWatchQLInvalidQueryError())?.reason).toBe("rejected");
  });
});

describe("which faults hold whatever project a query reads", () => {
  const FORBIDDEN = { violations: [{ code: "TABLE_FUNCTION" }] };

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it.each([
    ["lwql_unparseable", true],
    ["lwql_unknown_identifier", true],
    ["lwql_reserved_parameter_type", true],
    ["lwql_reserved_parameter_supplied", true],
    ["lwql_granularity_parameter_type", true],
    ["lwql_table_modifier_unsupported", true],
    // A stored value can raise it.
    ["lwql_invalid_query", false],
    // The required time window and the judge functions are switched on by project.
    ["lwql_not_permitted", false],
    // Raised only where a project's read is cut to shared windows.
    ["lwql_view_shadowed", false],
  ])("%s: %s", (code, isFromStatementAlone) => {
    expect(readQueryFailure(refusal({ code, meta: FORBIDDEN }))).toMatchObject({
      isBroken: true,
      isFromStatementAlone,
    });
  });
});

describe("isEmptyResult", () => {
  const columns = [
    { name: "day", type: "Nullable(DateTime64(3, 'UTC'))" },
    { name: "n", type: "UInt64" },
    { name: "cost", type: "Nullable(Float64)" },
    { name: "model", type: "LowCardinality(String)" },
  ];

  /** @scenario "What counts as an empty widget" */
  it.each([
    ["no rows", []],
    ["rows of times alone", [{ day: "2026-10-09 00:00:00.000" }]],
    ["zeros", [{ n: 0 }, { n: "0", cost: 0 }]],
    ["nothing, not a number and blank text", [{ cost: null }, { cost: Number.NaN, model: "" }]],
    ["a time beside zeros", [{ day: "2026-10-09 00:00:00.000", n: "0", cost: "nan" }]],
  ])("is empty for %s", (_what, rows) => {
    expect(isEmptyResult({ columns, rows })).toBe(true);
  });

  /** @scenario "What counts as an empty widget" */
  it.each([
    ["one number", [{ n: "0" }, { n: "3" }]],
    ["a name beside a zero", [{ model: "large", n: 0 }]],
    ["text that reads as zero", [{ model: "0" }]],
    ["a list", [{ tags: [] }]],
  ])("is not empty for %s", (_what, rows) => {
    expect(isEmptyResult({ columns, rows })).toBe(false);
  });
});

describe("missingAttributeFault", () => {
  /** @scenario "An empty widget that reads an attribute no trace has gets a card" */
  it.each([
    [["a"], 'the attribute "a", which'],
    [["a", "b"], 'the attributes "a" and "b", which'],
    [["a", "b", "c"], 'the attributes "a", "b" and "c", which'],
    [["a", "b", "c", "d", "e"], 'the attributes "a", "b", "c" and 2 more, which'],
  ])("names at most three of %j", (keys, words) => {
    expect(missingAttributeFault({ keys }).words).toBe(
      `Its query reads ${words} no trace has had in the last 30 days.`,
    );
  });
});

describe("boardCheckCards", () => {
  /** @scenario "An empty widget that reads an attribute no trace has gets a card" */
  it("says which attribute is missing, and that the application or the query may be to blame", () => {
    const [one] = brokenWidgets(1);
    const fault = missingAttributeFault({ keys: ["user.plan"] });

    expect(cardsFor({ broken: [{ ...one!, fault }] })).toMatchObject([
      {
        key: "board-check:widget:widget-1:missing-attribute",
        title: '"Widget 1" cannot show its data',
        body: 'Its query reads the attribute "user.plan", which no trace has had in the last 30 days.\n\nIf your application should send a missing attribute, check that it still does, under exactly that name. If it should not, the query needs to change.\n\nOpen the widget and fix its query, or ask Langy to fix it for you.',
      },
    ]);
  });

  /** @scenario "A widget whose query is broken gets a card that says why" */
  it("says which widget, what is wrong and what to do", () => {
    expect(cardsFor({ broken: brokenWidgets(1) })).toEqual([
      {
        key: "board-check:widget:widget-1:rejected",
        title: '"Widget 1" cannot show its data',
        body: "Its query fails when it runs.\n\nOpen the widget and fix its query, or ask Langy to fix it for you.",
        tone: "bad",
        validDays: 7,
        widget: { id: "widget-1", name: "Widget 1" },
      },
    ]);
  });

  it("sends the reader of a From LangWatch board to a copy of their own", () => {
    const [card] = cardsFor({ broken: brokenWidgets(1), kind: "template" });

    expect(card?.body).toContain('Choose "Duplicate to edit" on it');
  });

  it("keeps the longest widget name within a title", () => {
    const [widget] = brokenWidgets(1);
    const [card] = cardsFor({ broken: [{ ...widget!, name: "n".repeat(200) }] });

    expect(card?.title.length).toBeLessThanOrEqual(200);
  });

  /** @scenario "Many broken widgets get one card" */
  it("files a card each for three, and one that names them for four", () => {
    expect(cardsFor({ broken: brokenWidgets(3) })).toHaveLength(3);

    const cards = cardsFor({ broken: brokenWidgets(4) });

    expect(cards).toMatchObject([
      {
        key: "board-check:widgets",
        title: "4 widgets on this board cannot show their data",
        widget: null,
      },
    ]);
    for (const { name } of brokenWidgets(4)) expect(cards[0]?.body).toContain(`"${name}"`);
  });

  /** @scenario "Many broken widgets get one card" */
  it("names ten and counts the rest", () => {
    const [card] = cardsFor({ broken: brokenWidgets(12) });

    expect(card?.body).toContain('"Widget 10"');
    expect(card?.body).not.toContain('"Widget 11"');
    expect(card?.body).toContain("And 2 more.");
  });

  /** @scenario "A board problem is not filed again while its card is open" */
  it("leaves out what has an open card, and counts only the rest towards one card", () => {
    const openKeys = new Set(["board-check:widget:widget-1:rejected"]);

    expect(cardsFor({ broken: brokenWidgets(4), openKeys }).map(({ key }) => key)).toEqual([
      "board-check:widget:widget-2:rejected",
      "board-check:widget:widget-3:rejected",
      "board-check:widget:widget-4:rejected",
    ]);
  });

  /** @scenario "A board problem is not filed again while its card is open" */
  it("files no widget's card while the one for many is open", () => {
    const openKeys = new Set(["board-check:widgets"]);

    expect(cardsFor({ broken: brokenWidgets(2), openKeys })).toEqual([]);
    expect(cardsFor({ broken: brokenWidgets(9), openKeys })).toEqual([]);
  });

  /** @scenario "A project that stopped sending traces gets one card for the board" */
  it("dates the silence, once, beside the broken widgets", () => {
    const quietSince = Date.UTC(2026, 9, 9);
    const [quiet, ...rest] = cardsFor({ quietSince, broken: brokenWidgets(1) });

    expect(quiet).toMatchObject({
      key: "board-check:no-traffic",
      title: "This project has no new traces",
      tone: "watch",
      widget: null,
    });
    expect(quiet?.body).toContain(
      "No trace in this project started on or after 9 October 2026 (UTC)",
    );
    expect(rest).toHaveLength(1);
    expect(cardsFor({ quietSince, openKeys: new Set(["board-check:no-traffic"]) })).toEqual([]);
  });
});

describe("isBoardCheckCard", () => {
  it("tells the check's keys from Langy's, which hold no colon", () => {
    expect(isBoardCheckCard({ findingKey: "board-check:no-traffic" })).toBe(true);
    expect(isBoardCheckCard({ findingKey: "board-check-no-traffic" })).toBe(false);
    expect(isBoardCheckCard({ findingKey: null })).toBe(false);
  });
});

describe("the check's own limit", () => {
  /** @scenario "A board check that fails or takes too long never fails the run" */
  it("fits in the lease beside the longest wait a run may be set to", () => {
    expect(INSIGHT_DAILY_RUN_TURN_WAIT_MAX_MS + INSIGHT_BOARD_CHECK_MAX_MS).toBeLessThan(
      INSIGHT_DAILY_RUN_LEASE_MS,
    );
  });
});
