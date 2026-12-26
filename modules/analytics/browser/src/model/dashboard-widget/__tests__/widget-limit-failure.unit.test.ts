/**
 * A widget that failed on a limit says nothing is broken, what happened and the step that helps;
 * the editor preview prints the reason, then the registry's remedy.
 * @see modules/analytics/specs/analytics-widget-editor.feature
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */

import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";
import { describe, expect, it } from "vitest";

import {
  type WidgetLimitAudience,
  editorLimitError,
  isWidgetLimitFailure,
  refusalIgnoresTimeRange,
  widgetLimitWords,
  widgetServerHint,
} from "../widget-limit-failure.ts";

describe("editorLimitError", () => {
  /** @scenario "A limit failure in the preview names the reason and the editor step" */
  it("prints the memory limit's reason, then the editor's step", () => {
    const error: ChartQueryError = {
      code: "query_memory_exceeded",
      title: "This search was too large",
      message: "Narrow the search so it reads less, then try again.",
    };
    expect(editorLimitError(error)).toEqual({
      code: "query_memory_exceeded",
      title: "Couldn't load",
      message:
        "This widget needed more memory than LangWatch allows. " +
        "Pick a shorter time range, add a filter, or read fewer columns.",
    });
  });

  /** @scenario "A limit failure in the preview names the reason and the editor step" */
  it("prints the time limit's reason, then the editor's step", () => {
    const error: ChartQueryError = {
      code: "query_timeout",
      title: "This search took too long",
      message: "Narrow the time range or add a filter, then try again.",
    };
    expect(editorLimitError(error)).toEqual({
      code: "query_timeout",
      title: "Couldn't load",
      message:
        "This widget took longer than LangWatch allows. " +
        "Pick a shorter time range or add a filter.",
    });
  });

  /** @scenario "A limit failure in the preview names the reason and the editor step" */
  it("prints the data-read limit's reason, then the editor's step", () => {
    const error: ChartQueryError = {
      code: "query_scan_limit_exceeded",
      title: "This query read too much data",
      message: "Narrow the time range or add filters so the query reads less.",
    };
    expect(editorLimitError(error).message).toBe(
      "This widget had to read more data than LangWatch allows. " +
        "Pick a shorter time range or add a filter.",
    );
  });

  /** @scenario "The widget editor sees the server's hint; a reader keeps the reader text" */
  it("prints the server's hint in place of the editor step when the refusal carries one", () => {
    const hint =
      "traces was read with no lower bound on OccurredAt, so it read the project's whole history.";
    const error: ChartQueryError = {
      code: "query_memory_exceeded",
      title: "This search was too large",
      message: "Narrow the search so it reads less, then try again.",
      hint,
    };
    expect(editorLimitError(error).message).toBe(
      `This widget needed more memory than LangWatch allows. ${hint}`,
    );
  });

  /** @scenario "A saved widget with no time window shows its editor the view and the rewrite" */
  it("prints a refusal's hint in place of the registry's words", () => {
    const hint =
      "Add a lower bound on traces.OccurredAt: WHERE OccurredAt >= now() - INTERVAL 7 DAY.";
    const error: ChartQueryError = {
      code: "lwql_not_permitted",
      title: "This query isn't allowed here",
      message: "This endpoint runs one read-only SELECT over the analytics datasets.",
      hint,
    };
    expect(editorLimitError(error)).toEqual({ ...error, message: hint });
  });

  /** @scenario "A limit failure in the preview names the reason and the editor step" */
  it("leaves any other failure unchanged", () => {
    const error: ChartQueryError = {
      code: "lwql_not_permitted",
      title: "Not permitted",
      message: "You may not see this.",
    };
    expect(editorLimitError(error)).toBe(error);
  });
});

describe("isWidgetLimitFailure", () => {
  it("is false for names an object inherits", () => {
    expect(isWidgetLimitFailure("constructor")).toBe(false);
    expect(isWidgetLimitFailure("toString")).toBe(false);
    expect(isWidgetLimitFailure("query_timeout")).toBe(true);
  });

  /** @scenario "An editable widget that reads too much data says so" */
  it("counts every heavy-query limit and nothing else", () => {
    expect(isWidgetLimitFailure("query_memory_exceeded")).toBe(true);
    expect(isWidgetLimitFailure("query_scan_limit_exceeded")).toBe(true);
    expect(isWidgetLimitFailure("lwql_unknown_identifier")).toBe(false);
  });
});

describe("widgetLimitWords", () => {
  const READER_STEP = "Pick a shorter time range.";
  const EDITOR_STEP = "Pick a shorter time range or add a filter.";
  const ASK = "Ask someone who can edit this dashboard to change the query.";
  const BUILT_IN: WidgetLimitAudience = { kind: "built_in" };
  const CAN_EDIT: WidgetLimitAudience = { kind: "editable", onEditCode: () => undefined };
  const CANNOT_EDIT: WidgetLimitAudience = { kind: "editable" };
  const words = (code: string, audience: WidgetLimitAudience | undefined) =>
    widgetLimitWords({ code, audience });

  describe("when the query runs out of time", () => {
    const OVER_TIME = "Nothing is broken. This widget took longer than LangWatch allows.";

    /** @scenario "A widget whose query runs out of time says it took longer than LangWatch allows" */
    it("says nothing is broken, names the time limit and the step for each reader", () => {
      expect(words("query_timeout", CAN_EDIT)).toEqual({
        message: `${OVER_TIME} ${EDITOR_STEP}`,
        shortMessage: "Took too long.",
      });
      expect(words("query_timeout", CANNOT_EDIT)).toEqual({
        message: `${OVER_TIME} ${READER_STEP}`,
        note: ASK,
        shortMessage: "Took too long.",
        shortNote: "Ask someone to edit it.",
      });
      expect(words("query_timeout", BUILT_IN)).toEqual({ message: `${OVER_TIME} ${READER_STEP}` });
    });

    /** @scenario "A widget with no audience gets the built-in limit words" */
    it("gives a card with no audience the built-in words", () => {
      expect(words("query_timeout", undefined)).toEqual(words("query_timeout", BUILT_IN));
    });
  });

  describe("when the query runs out of memory", () => {
    const OVER_MEMORY = "Nothing is broken. This widget needed more memory than LangWatch allows.";
    const MEMORY_READER_STEP = "A shorter time range may help.";

    /** @scenario "An editable widget that fails on memory says its query used too much" */
    it("tells an editor to pick a shorter time range, add a filter, or read fewer columns", () => {
      expect(words("query_memory_exceeded", CAN_EDIT)).toEqual({
        message: `${OVER_MEMORY} Pick a shorter time range, add a filter, or read fewer columns.`,
        shortMessage: "Hit the memory limit.",
      });
    });

    /** @scenario "A reader who cannot edit is told to ask someone who can" */
    it("offers a reader who cannot edit a shorter time range as a try, then the ask", () => {
      expect(words("query_memory_exceeded", CANNOT_EDIT)).toEqual({
        message: `${OVER_MEMORY} ${MEMORY_READER_STEP}`,
        note: ASK,
        shortMessage: "Hit the memory limit.",
        shortNote: "Ask someone to edit it.",
      });
    });

    /** @scenario "A widget with no audience gets the built-in limit words" */
    it("gives a built-in card and a card with no audience the same words", () => {
      const expected = { message: `${OVER_MEMORY} ${MEMORY_READER_STEP}` };
      expect(words("query_memory_exceeded", BUILT_IN)).toEqual(expected);
      expect(words("query_memory_exceeded", undefined)).toEqual(expected);
    });
  });

  describe("when the query reads too much data", () => {
    const OVER_DATA = "Nothing is broken. This widget had to read more data than LangWatch allows.";

    /** @scenario "An editable widget that reads too much data says so" */
    it("says nothing is broken and gives the step for each reader", () => {
      expect(words("query_scan_limit_exceeded", CAN_EDIT)).toEqual({
        message: `${OVER_DATA} ${EDITOR_STEP}`,
        shortMessage: "Read too much data.",
      });
      expect(words("query_scan_limit_exceeded", CANNOT_EDIT)).toMatchObject({
        message: `${OVER_DATA} ${READER_STEP}`,
        note: ASK,
      });
    });

    /** @scenario "A widget with no audience gets the built-in limit words" */
    it("gives a built-in card and a card with no audience the same words", () => {
      const expected = { message: `${OVER_DATA} ${READER_STEP}` };
      expect(words("query_scan_limit_exceeded", BUILT_IN)).toEqual(expected);
      expect(words("query_scan_limit_exceeded", undefined)).toEqual(expected);
    });
  });

  describe("when no time range makes the refused reads shorter", () => {
    const REASONS = [
      ["query_timeout", "This widget took longer than LangWatch allows."],
      ["query_memory_exceeded", "This widget needed more memory than LangWatch allows."],
      ["query_scan_limit_exceeded", "This widget had to read more data than LangWatch allows."],
    ] as const;

    /** @scenario "A card proposes no time range when the server says none helps" */
    it.each(REASONS)("gives a reader no time range step on %s", (code, reason) => {
      const message = `Nothing is broken. ${reason}`;
      const refused = { code, ignoresTimeRange: true };

      expect(widgetLimitWords({ ...refused, audience: CANNOT_EDIT })).toMatchObject({
        message,
        note: ASK,
      });
      expect(widgetLimitWords({ ...refused, audience: BUILT_IN })).toEqual({ message });
    });

    /** @scenario "The widget editor sees the server's hint; a reader keeps the reader text" */
    it("leaves an editor's words as they are", () => {
      const refused = { code: "query_timeout", audience: CAN_EDIT, hint: "Read fewer columns." };

      expect(widgetLimitWords({ ...refused, ignoresTimeRange: true })).toEqual(
        widgetLimitWords(refused),
      );
    });

    /** @scenario "A card proposes no time range when the server says none helps" */
    it.each(REASONS)("gives an editor with no hint no time range step on %s", (code, reason) => {
      const refused = { code, title: "Refused", message: "No.", ignoresTimeRange: true };

      expect(widgetLimitWords({ ...refused, audience: CAN_EDIT })?.message).toBe(
        `Nothing is broken. ${reason}`,
      );
      expect(editorLimitError(refused).message).toBe(reason);
    });
  });

  describe("when the failure is not a limit", () => {
    const AUDIENCES = [BUILT_IN, CAN_EDIT, CANNOT_EDIT, undefined];

    /** @scenario "A failure that is not a limit keeps its existing message" */
    it.each(AUDIENCES)("keeps the registry's words for %o", (audience) => {
      expect(words("lwql_unknown_identifier", audience)).toBeNull();
    });
  });
});

describe("refusalIgnoresTimeRange", () => {
  const NO_EFFECT = { view: "prompt_versions", window: "no-effect", wideColumns: ["ConfigData"] };
  const BOUNDED = { view: "trace_metrics", window: "reaches-scan", wideColumns: [] };

  /** @scenario "A card proposes no time range when the server says none helps" */
  it.each([
    ["the server says so", { ignoresTimeRange: true }, true],
    [
      "it says so beside a read a time range shortens",
      { reads: [NO_EFFECT, BOUNDED], ignoresTimeRange: true },
      true,
    ],
    ["it does not say so", { reads: [NO_EFFECT, BOUNDED] }, false],
    ["the flag is malformed", { ignoresTimeRange: "yes" }, false],
    ["it carries nothing", {}, false],
  ])("follows the server's flag when %s", (_case, meta, expected) => {
    expect(refusalIgnoresTimeRange({ meta })).toBe(expected);
  });
});

describe("widgetServerHint", () => {
  /** @scenario "The widget editor sees the server's hint; a reader keeps the reader text" */
  it("reads the hint a limit refusal carries", () => {
    expect(widgetServerHint({ meta: { hint: "Read fewer columns." } })).toBe("Read fewer columns.");
  });

  /** @scenario "A saved widget with no time window shows its editor the view and the rewrite" */
  it("reads the hint of a TIME_RANGE_REQUIRED violation", () => {
    const meta = {
      violations: [
        {
          code: "GATED_COLUMN",
          clause: "projection",
          message: "CapturedInput is not visible to you.",
          hint: "Remove the field.",
        },
        {
          code: "TIME_RANGE_REQUIRED",
          clause: "filter",
          message: "traces reads its whole history.",
          hint: "Add a lower bound on traces.OccurredAt.",
        },
      ],
    };
    expect(widgetServerHint({ meta })).toBe("Add a lower bound on traces.OccurredAt.");
  });

  /** @scenario "The widget editor sees the server's hint; a reader keeps the reader text" */
  it("has none for any other refusal", () => {
    expect(widgetServerHint({ meta: { violations: [] } })).toBeUndefined();
    expect(widgetServerHint({ meta: { hint: 3 } })).toBeUndefined();
  });
});
