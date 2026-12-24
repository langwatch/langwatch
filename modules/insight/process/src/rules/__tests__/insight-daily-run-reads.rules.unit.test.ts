/**
 * @vitest-environment node
 * How a run's queries ended: the server's record of its turn's keys settles them, and the
 * turn's tool calls only tell whether it tried any the record does not hold.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { describe, expect, it } from "vitest";

import { checkRunAnswer } from "../insight-daily-run-answer.rules.ts";
import { queriesOfRun, type RecordedQueries } from "../insight-daily-run-reads.rules.ts";

const shellCall = (command: string, rest: Record<string, unknown> = {}) => ({
  type: "tool-bash",
  toolCallId: "call-1",
  state: "output-available",
  input: { command },
  output: '{"rows": []}',
  ...rest,
});
const QUERY = shellCall('langwatch query "SELECT count() FROM traces" --format json');
const card = (findings: readonly unknown[]) => ({
  type: "langy-card",
  blockId: "daily-insights",
  kind: "insights",
  provenance: "derived",
  card: { kind: "insights", blockId: "daily-insights", findings },
});
const recordOf = (tried: number, failed: number, unconfirmed = 0): RecordedQueries => ({
  kind: "read",
  counts: { tried, failed, unconfirmed },
});
const STORED = [{ id: "widget-cost", name: "Cost", queries: ["SELECT 1"] }];

const answerOf = ({
  recorded,
  calls = [QUERY],
  findings = [],
  widgets = STORED,
}: {
  recorded: RecordedQueries;
  calls?: readonly unknown[];
  findings?: readonly unknown[];
  widgets?: readonly { id: string; name: string; queries: readonly string[] }[];
}) => {
  const parts = [...calls, card(findings)];
  const isQueryStored = widgets.some(({ queries }) => queries.length > 0);
  const queries = queriesOfRun({ recorded, parts, isQueryStored });
  return checkRunAnswer({ text: "", parts, maxInsights: 3, widgets, queries });
};

describe("given an answer with no findings", () => {
  describe("when every recorded query failed", () => {
    /** @scenario "An empty answer from a run whose every query failed is refused" */
    it("refuses the answer", () => {
      expect(answerOf({ recorded: recordOf(2, 2) })).toEqual({ ok: false, reason: "bad_output" });
    });
  });

  describe("when one recorded query failed and one ended well", () => {
    /** @scenario "A failed query followed by one that ran leaves a quiet day quiet" */
    it("takes the answer and counts 1 of 2 failed", () => {
      expect(answerOf({ recorded: recordOf(2, 1) })).toEqual({
        ok: true,
        findings: [],
        queries: { tried: 2, failed: 1, unconfirmed: 0 },
      });
    });
  });

  describe("when a recorded query never ended", () => {
    /** @scenario "A query that never ended couldn't be confirmed" */
    it("takes the answer, counting it unconfirmed", () => {
      expect(answerOf({ recorded: recordOf(2, 1, 1) })).toEqual({
        ok: true,
        findings: [],
        queries: { tried: 2, failed: 1, unconfirmed: 1 },
      });
    });
  });
});

describe("given the shell commands of tasks#1468 points 3 and 4", () => {
  /** @scenario "A run's queries settle from the record whatever its shell commands say" */
  it.each([
    ["two commands in one call", 'langwatch query "SELECT 1" && langwatch query "SELECT 2"'],
    ["a loop", 'for d in 1 2; do langwatch query "SELECT $d"; done'],
    ["timeout 60", 'timeout 60 langwatch query "SELECT 1"'],
    ["an if", 'if langwatch query "SELECT 1"; then echo ok; fi'],
    ["--project help", 'langwatch query "SELECT 1" --project help'],
  ])("counts what the record holds for %s", (_what, command) => {
    for (const state of ["output-available", "output-error"]) {
      const calls = [shellCall(command, { state, errorText: "Command exited with code 1" })];

      expect(
        queriesOfRun({ recorded: recordOf(3, 1, 1), parts: calls, isQueryStored: true }),
      ).toEqual({
        tried: 3,
        failed: 1,
        unconfirmed: 1,
      });
      expect(answerOf({ recorded: recordOf(2, 2), calls })).toEqual({
        ok: false,
        reason: "bad_output",
      });
    }
  });
});

describe("given a record that holds no query", () => {
  /** @scenario "A run whose record holds no query but whose turn made a tool call couldn't confirm it" */
  it.each([
    ["a shell call", QUERY],
    [
      "a langwatch tool call",
      { type: "tool-langwatch.dashboard.widget", state: "output-available" },
    ],
  ])("counts queries tried but unconfirmed after %s", (_what, call) => {
    expect(answerOf({ recorded: recordOf(0, 0), calls: [call] })).toEqual({
      ok: true,
      findings: [],
      queries: { tried: 0, failed: 0, unconfirmed: 0, isTriedUnknown: true },
    });
  });

  /** @scenario "A run that tried no query says so" */
  it("counts none tried when the turn made no tool call", () => {
    expect(
      queriesOfRun({ recorded: recordOf(0, 0), parts: [card([])], isQueryStored: true }),
    ).toEqual({
      tried: 0,
      failed: 0,
      unconfirmed: 0,
    });
  });
});

describe("given a record that cannot be read", () => {
  /** @scenario "A run whose record cannot be read couldn't confirm its queries" */
  it("counts queries tried but unconfirmed, even with no tool call", () => {
    expect(
      queriesOfRun({ recorded: { kind: "unreadable" }, parts: [], isQueryStored: true }),
    ).toEqual({
      tried: 0,
      failed: 0,
      unconfirmed: 0,
      isTriedUnknown: true,
    });
  });
});

describe("given an answer with a finding", () => {
  /** @scenario "Failed queries do not refuse an answer that holds a finding" */
  it("takes the finding though every query failed", () => {
    const finding = { title: "Cost doubled", body: "From 41 to 96 dollars.", tone: "bad" };

    expect(answerOf({ recorded: recordOf(1, 1), findings: [finding] })).toMatchObject({
      ok: true,
      findings: [{ title: "Cost doubled" }],
    });
  });
});

describe("given a board none of whose widgets stores a query", () => {
  /** @scenario "A board with no stored query needs no query" */
  it("keeps no counts for a run that tried no query", () => {
    const widgets = [{ id: "widget-cost", name: "Cost", queries: [] }];

    expect(answerOf({ recorded: recordOf(0, 0), calls: [], widgets })).toEqual({
      ok: true,
      findings: [],
    });
  });

  /** @scenario "A board with no stored query needs no query" */
  it("keeps no counts when the read record holds none though the turn made a shell call", () => {
    const widgets = [{ id: "widget-cost", name: "Cost", queries: [] }];

    expect(answerOf({ recorded: recordOf(0, 0), widgets })).toEqual({ ok: true, findings: [] });
  });

  /** @scenario "A board with no stored query needs no query" */
  it("counts queries tried but unconfirmed when the record cannot be read", () => {
    const widgets = [{ id: "widget-cost", name: "Cost", queries: [] }];

    expect(answerOf({ recorded: { kind: "unreadable" }, widgets })).toEqual({
      ok: true,
      findings: [],
      queries: { tried: 0, failed: 0, unconfirmed: 0, isTriedUnknown: true },
    });
  });
});
