import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  averageRowBytes,
  countedConditions,
  dailyOf,
  estimateCacheKey,
  estimateWindow,
  matchStatement,
  normaliseCondition,
  protectionsFingerprint,
  sizingStatement,
  windowParameters,
} from "../online-evaluation-estimate.rules.ts";

const NOW = Temporal.Instant.from("2026-12-13T10:00:00Z");
const PROTECTIONS = { canSeeCosts: true, catalogue: { permissions: ["traces:view"] } } as const;

describe("online evaluation estimate rules", () => {
  describe("when the window is picked from the traffic", () => {
    it("counts the last 7 days while the project sends up to 100,000 traces a day", () => {
      const window = estimateWindow({ tracesLastDay: 100_000, now: NOW });
      expect(window.days).toBe(7);
      expect(window.start.toString()).toBe("2026-12-06T10:00:00Z");
      expect(window.end.toString()).toBe("2026-12-13T10:00:00Z");
    });

    it("counts the last 24 hours above 100,000 traces a day", () => {
      const window = estimateWindow({ tracesLastDay: 100_001, now: NOW });
      expect(window.days).toBe(1);
      expect(window.start.toString()).toBe("2026-12-12T10:00:00Z");
    });
  });

  it("renders the window as ClickHouse DateTime64(3) parameters", () => {
    expect(windowParameters({ start: NOW.subtract({ hours: 24 }), end: NOW })).toEqual({
      online_estimate_from: "2026-12-12 10:00:00.000",
      online_estimate_to: "2026-12-13 10:00:00.000",
    });
  });

  describe("when a condition is normalised", () => {
    it("collapses whitespace outside quotes and trims it", () => {
      expect(normaliseCondition("  Attributes['a']   =\n 'x'  ")).toBe("Attributes['a'] = 'x'");
    });

    it("keeps whitespace inside a quoted value", () => {
      expect(normaliseCondition("CapturedInput LIKE '%two  spaces%'")).toBe(
        "CapturedInput LIKE '%two  spaces%'",
      );
    });

    /** @scenario "A line comment in a condition does not swallow the window" */
    it("drops a line comment outside quotes and keeps one inside", () => {
      expect(normaliseCondition("(TraceId -- note\n  != '--x')")).toBe("(TraceId != '--x')");
      expect(
        matchStatement({ conditions: [normaliseCondition("a = 1 -- trailing")], level: "trace" }),
      ).toContain("(a = 1) AND OccurredAt >=");
    });

    it("keeps an escaped quote inside a quoted value", () => {
      expect(normaliseCondition("a = 'it\\'s   ok'   AND b")).toBe("a = 'it\\'s   ok' AND b");
    });
  });

  /** @scenario "A batch evaluation's period condition is left out of the count" */
  it("leaves the period condition out and sorts the rest", () => {
    expect(
      countedConditions([
        { text: "OccurredAt >= {dashboard_context_period_start:DateTime64(3)}", kind: "period" },
        { text: "b   = 1", kind: "attribute" },
        { text: "a = 2", kind: "attribute" },
      ]),
    ).toEqual(["a = 2", "b = 1"]);
  });

  /** @scenario "A conversation evaluation counts conversations, not traces" */
  it("groups a conversation-level match by the conversation id and drops traces without one", () => {
    const sql = matchStatement({ conditions: ["a = 1"], level: "conversation" });
    expect(sql).toMatch(/^SELECT any\(TraceId\) AS TraceId FROM traces WHERE \(a = 1\) AND /);
    expect(sql).toMatch(/!= '' GROUP BY /);
  });

  it("bounds every trace-level match by the window", () => {
    expect(matchStatement({ conditions: ["a = 1"], level: "trace" })).toBe(
      "SELECT TraceId FROM traces WHERE (a = 1) AND " +
        "OccurredAt >= {online_estimate_from:DateTime64(3)} " +
        "AND OccurredAt < {online_estimate_to:DateTime64(3)}",
    );
  });

  it("sizes a draft with no variables from the captured input and output", () => {
    const sql = sizingStatement({ conditions: [], variables: [] });
    expect(sql).toMatch(/^SELECT TraceId, CapturedInput AS input, CapturedOutput AS output, /);
    expect(sql).toContain("OccurredAt < {online_estimate_to:DateTime64(3)}");
  });

  /** @scenario "The images and audio an LLM judge reads are priced" */
  it("reads the files of the captured text a draft selects, or of both sides when it selects none", () => {
    const filesOf = (...variables: string[]) =>
      sizingStatement({ conditions: [], variables }).match(/media_refs\.\w+/g);

    expect(filesOf("CapturedOutput AS output")).toEqual(["media_refs.output"]);
    expect(filesOf("CapturedInput AS question")).toEqual(["media_refs.input"]);
    expect(filesOf("Trace AS trace")).toEqual(["media_refs.input", "media_refs.output"]);
  });

  /** @scenario "Viewers with different protections never share a count" */
  it("fingerprints viewers who see different things differently", () => {
    const sees = protectionsFingerprint(PROTECTIONS);
    const seesLess = protectionsFingerprint({ ...PROTECTIONS, canSeeCosts: false });
    expect(sees).not.toBe(seesLess);
    expect(estimateCacheKey(["count", sees])).not.toBe(estimateCacheKey(["count", seesLess]));
  });

  /** @scenario "A viewer who cannot see tool calls never shares a count with one who can" */
  it("fingerprints a viewer without tool access apart, and an unnamed tools category as visible", () => {
    const withTools = (canSee: boolean) =>
      protectionsFingerprint({ ...PROTECTIONS, contentCategories: { tools: { canSee } } });
    expect(withTools(false)).not.toBe(withTools(true));
    expect(protectionsFingerprint(PROTECTIONS)).toBe(withTools(true));
  });

  /** @scenario "Viewers with different protections never share a count" */
  it("fingerprints a viewer with restricted content hidden apart", () => {
    const contentCategories = { restricted: { canSee: false } };

    expect(protectionsFingerprint({ ...PROTECTIONS, contentCategories })).not.toBe(
      protectionsFingerprint(PROTECTIONS),
    );
  });

  describe("when a count becomes a daily figure", () => {
    it("divides a count by the window's days", () => {
      expect(dailyOf({ count: 1_400, limit: 1_000_000, days: 7 })).toEqual({
        perDay: 200,
        isAtLeast: false,
      });
    });

    /** @scenario "A count that reaches its cap reads as a floor" */
    it("reads a count past its limit as at least the limit", () => {
      expect(dailyOf({ count: 1_000_001, limit: 1_000_000, days: 1 })).toEqual({
        perDay: 1_000_000,
        isAtLeast: true,
      });
    });
  });

  it("averages the bytes of the variable columns, leaving TraceId out", () => {
    expect(
      averageRowBytes([
        { TraceId: "a-long-trace-id", input: "abcd", output: "ef" },
        { TraceId: "b", input: "ab", output: null },
      ]),
    ).toBe(4);
  });
});
