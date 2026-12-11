/**
 * A widget save refused for want of a time window: each read's reason and rewrite, in order,
 * shown inline where the write can show it; any other failure raises the board's notice.
 * @see specs/lwql/query-errors.feature
 */
import { describe, expect, it } from "vitest";

import { routeWriteFailure, widgetSaveRefusal } from "../widget-save-refusal.ts";

/** A refusal as the tRPC client carries it. */
const refused = ({ code = "lwql_not_permitted", meta }: { code?: string; meta: unknown }) => ({
  data: { error: { code, httpStatus: 400, meta } },
});

const traces = {
  code: "TIME_RANGE_REQUIRED",
  clause: "filter",
  message: "traces reads its whole history.",
  hint: "Add WHERE OccurredAt >= now() - INTERVAL 7 DAY.",
};
const evaluations = {
  code: "TIME_RANGE_REQUIRED",
  clause: "filter",
  message: "evaluations reads its whole history.",
};
const hiddenView = {
  code: "TABLE_NOT_ALLOWED",
  clause: "from",
  message: "secret_view is not a view you can read.",
  hint: "Read a view the schema lists.",
};

describe("widgetSaveRefusal", () => {
  /** @scenario "The widget editor shows a save refused for want of a time window inline" */
  it("joins every time-window read's reason and rewrite, in order", () => {
    const refusal = widgetSaveRefusal(
      refused({ meta: { violations: [traces, { ...traces, message: "spans too." }] } }),
    );

    expect(refusal).toBe(`${traces.message} ${traces.hint} spans too. ${traces.hint}`);
  });

  /** @scenario "The widget editor shows a save refused for want of a time window inline" */
  it("says the reason alone for a read that carries no hint", () => {
    expect(widgetSaveRefusal(refused({ meta: { violations: [evaluations] } }))).toBe(
      evaluations.message,
    );
  });

  /** @scenario "The widget editor shows a save refused for want of a time window inline" */
  it("keeps only the time-window reads when the refusal mixes codes", () => {
    const refusal = widgetSaveRefusal(
      refused({ meta: { violations: [hiddenView, traces, evaluations] } }),
    );

    expect(refusal).toBe(`${traces.message} ${traces.hint} ${evaluations.message}`);
  });

  /** @scenario "The widget editor shows a save refused for want of a time window inline" */
  it("has no words for a refusal with no time-window read, or another code", () => {
    expect(widgetSaveRefusal(refused({ meta: { violations: [hiddenView] } }))).toBeUndefined();
    expect(widgetSaveRefusal(refused({ meta: {} }))).toBeUndefined();
    expect(
      widgetSaveRefusal(refused({ code: "lwql_unavailable", meta: { violations: [traces] } })),
    ).toBeUndefined();
    expect(widgetSaveRefusal(new Error("network down"))).toBeUndefined();
  });
});

describe("routeWriteFailure", () => {
  const timeWindow = refused({ meta: { violations: [traces] } });

  /** @scenario "The widget editor shows a save refused for want of a time window inline" */
  it("sends a time-window refusal inline when the write can show it there", () => {
    expect(routeWriteFailure({ error: timeWindow, canShowInline: true })).toEqual({
      kind: "inline",
      refusal: `${traces.message} ${traces.hint}`,
    });
  });

  /** @scenario "The widget editor shows a save refused for want of a time window inline" */
  it("raises the notice for any other failure, or a write with nowhere inline to show it", () => {
    const hidden = refused({ meta: { violations: [hiddenView] } });

    expect(routeWriteFailure({ error: hidden, canShowInline: true })).toEqual({ kind: "notice" });
    expect(routeWriteFailure({ error: timeWindow, canShowInline: false })).toEqual({
      kind: "notice",
    });
  });
});
