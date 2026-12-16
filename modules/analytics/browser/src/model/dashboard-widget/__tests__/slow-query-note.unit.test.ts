/**
 * Which of a run's diagnostics the widget editor shows as its slow-query banner.
 * @see specs/lwql/slow-queries.feature
 */
import { describe, expect, it } from "vitest";

import { slowQueryNoteOf } from "../slow-query-note.ts";

describe("given a run's diagnostics", () => {
  describe("when one is a SLOW_QUERY note", () => {
    it("answers its message", () => {
      expect(
        slowQueryNoteOf([
          { code: "UNBOUNDED_TIME_RANGE", message: "traces was read with no condition" },
          { code: "SLOW_QUERY", message: "Slow query: the database spent 6.0 s on it" },
        ]),
      ).toBe("Slow query: the database spent 6.0 s on it");
    });
  });

  describe("when the SLOW_QUERY note carries no text message", () => {
    it("answers null, so no empty banner shows", () => {
      expect(slowQueryNoteOf([{ code: "SLOW_QUERY", meta: { elapsedMs: 6_000 } }])).toBeNull();
    });
  });

  describe("when there is no SLOW_QUERY note", () => {
    it("answers null", () => {
      expect(slowQueryNoteOf([{ code: "UNBOUNDED_TIME_RANGE", message: "x" }])).toBeNull();
    });
  });
});
