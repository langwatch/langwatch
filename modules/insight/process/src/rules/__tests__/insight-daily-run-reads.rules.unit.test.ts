/**
 * @vitest-environment node
 * Whether a run's turn read anything, by its tool calls as Langy keeps them: a statement given
 * straight to `langwatch query` stays a shell call, and a widget read is typed by its command.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { describe, expect, it } from "vitest";

import { checkRunAnswer } from "../insight-daily-run-answer.rules.ts";
import { hasOnlyFailedReads } from "../insight-daily-run-reads.rules.ts";

const QUERY =
  'langwatch query "SELECT count() AS n FROM trace_metrics" --projects p1 --format json';
const WIDGET_GET = "langwatch dashboard widget get dashboard-1 widget-cost --format json";
const BANNER = "Using API key from LANGWATCH_API_KEY. Switch: langwatch login --project | --device";
const FAILURE = JSON.stringify({
  ok: false,
  error: { code: "lwql_unparseable", message: "The statement could not be parsed" },
});
const HEADLINE = "Failed to run statement: The statement could not be parsed";
const ANALYTICS = "langwatch analytics query --metric total-cost --format json";
const CHAIN = `${QUERY} | head -c 4000; ${QUERY} | head -c 4000`;
const LOOP = `for day in 1 2; do\n${QUERY} --param day=$day | head -c 4000\ndone`;
const ROWS = JSON.stringify({ rows: [{ n: 41 }], diagnostics: [] }, null, 2);

const call = ({ command, ...rest }: { command: string } & Record<string, unknown>) => ({
  type: "tool-bash",
  toolCallId: "call-1",
  input: { command },
  ...rest,
});
const errored = (command = QUERY) =>
  call({ command, state: "output-error", errorText: `${FAILURE}\nCommand exited with code 1` });
const printed = (output: string, command = QUERY) =>
  call({ command, state: "output-available", output });
const definitionRead = (command = WIDGET_GET) => ({
  ...printed(JSON.stringify({ kind: "json", payload: { id: "widget-cost" } }), command),
  type: "tool-langwatch.dashboard.widget",
});

const card = (findings: readonly unknown[]) => ({
  type: "langy-card",
  blockId: "daily-insights",
  kind: "insights",
  provenance: "derived",
  card: { kind: "insights", blockId: "daily-insights", findings },
});
const check = ({
  calls,
  findings = [],
}: {
  calls: readonly unknown[];
  findings?: readonly unknown[];
}) => checkRunAnswer({ text: "", parts: [...calls, card(findings)], maxInsights: 3, widgets: [] });

const REFUSED = { ok: false, reason: "bad_output" };
const QUIET = { ok: true, findings: [] };

describe("given an answer with no findings", () => {
  describe("when every query of the run failed", () => {
    /** @scenario "An empty answer from a run whose every query failed is refused" */
    it("refuses the answer when each call ended in an error", () => {
      expect(check({ calls: [errored(), errored()] })).toEqual(REFUSED);
    });

    /** @scenario "An empty answer from a run whose every query failed is refused" */
    it.each([
      ["an error document", FAILURE],
      ["an error document under the key banner", `${BANNER}\n${FAILURE}`],
      ["an error document cut short", `${BANNER}\n${FAILURE.slice(0, 60)}…`],
      ["an error document with its keys in another order", '{"error":{"code":"x"},"ok":false}'],
      ["an indented error document", JSON.stringify(JSON.parse(FAILURE), null, 2)],
      ["the headline a filter left", "null\nFailed to run statement: it could not be parsed"],
      ["a failure kept as text", JSON.stringify({ kind: "text", text: `${BANNER}\n${FAILURE}` })],
    ])("refuses the answer when an ordinary result holds %s", (_what, output) => {
      expect(check({ calls: [printed(output, `${QUERY} | head -c 4000`)] })).toEqual(REFUSED);
    });
  });

  describe("when a widget's definition was read and every query failed", () => {
    /** @scenario "A widget's definition read does not stand in for its numbers" */
    it("refuses the answer", () => {
      expect(check({ calls: [definitionRead(), errored()] })).toEqual(REFUSED);
    });

    /** @scenario "A widget's definition read does not stand in for its numbers" */
    it("refuses the answer when one shell call chained the two", () => {
      expect(check({ calls: [errored(`${WIDGET_GET} && ${QUERY}`)] })).toEqual(REFUSED);
    });
  });

  describe("when a query failed and a later one succeeded", () => {
    /** @scenario "A failed query followed by one that ran leaves a quiet day quiet" */
    it("takes the answer", () => {
      expect(check({ calls: [errored(), printed(FAILURE), printed(ROWS)] })).toEqual(QUIET);
    });
  });

  describe("when one shell call ran several queries", () => {
    /** @scenario "A shell call that ran several queries read the day when one of them ran" */
    it.each([
      ["a chain", CHAIN, `${FAILURE}\n${HEADLINE}\n${ROWS}`],
      ["a chain whose failure came last", CHAIN, `${ROWS}\n${FAILURE}\n${HEADLINE}`],
      ["a loop", LOOP, `${FAILURE}\n${HEADLINE}\n${ROWS}`],
      ["compact answers", CHAIN, `${FAILURE}\n${JSON.stringify(JSON.parse(ROWS))}`],
      ["tables", CHAIN, `✖ ${HEADLINE}\n✔ 1 row in 12ms\n\nn\n41`],
    ])("takes the answer when one failed and another ran, in %s", (_what, command, output) => {
      expect(check({ calls: [printed(output, command)] })).toEqual(QUIET);
    });

    /** @scenario "A shell call that ran several queries read the day when one of them ran" */
    it("takes the answer when the last failure ended the call in an error", () => {
      const ended = call({
        command: `${QUERY}; ${QUERY}`,
        state: "output-error",
        errorText: `${ROWS}\n${FAILURE}\nCommand exited with code 1`,
      });

      expect(check({ calls: [ended] })).toEqual(QUIET);
    });

    /** @scenario "An empty answer from a run whose every query failed is refused" */
    it.each([
      ["a chain", CHAIN],
      ["a loop", LOOP],
    ])("refuses the answer when all of them failed, in %s", (_what, command) => {
      const output = `${FAILURE}\n${HEADLINE}\n${FAILURE}\n${HEADLINE}`;

      expect(check({ calls: [printed(output, command)] })).toEqual(REFUSED);
    });
  });

  describe("when an analytics query followed a failed one", () => {
    /** @scenario "An analytics query counts as a query" */
    it("takes the answer when it returned numbers", () => {
      const payload = { currentPeriod: [{ date: 1, cost: 41 }], previousPeriod: [] };
      const kept = {
        ...printed(JSON.stringify({ kind: "json", payload }), ANALYTICS),
        type: "tool-langwatch.analytics.query",
      };

      expect(check({ calls: [errored(), kept] })).toEqual(QUIET);
      expect(
        check({
          calls: [printed(`${FAILURE}\n${JSON.stringify(payload)}`, `${QUERY}; ${ANALYTICS}`)],
        }),
      ).toEqual(QUIET);
    });

    /** @scenario "An analytics query counts as a query" */
    it("refuses the answer when it failed too", () => {
      const headline = "null\nFailed to query analytics: the service is unavailable";

      expect(check({ calls: [errored(), errored(ANALYTICS)] })).toEqual(REFUSED);
      expect(
        check({ calls: [errored(), printed(headline, `${ANALYTICS} | jq .currentPeriod`)] }),
      ).toEqual(REFUSED);
    });
  });

  describe("when the reads succeeded", () => {
    /** @scenario "A failed query followed by one that ran leaves a quiet day quiet" */
    it("takes the answer, though a row quotes an error", () => {
      const rows = JSON.stringify({ rows: [{ message: FAILURE }] }, null, 2);

      expect(check({ calls: [definitionRead(), printed(rows)] })).toEqual(QUIET);
    });
  });
});

describe("given an answer with a finding", () => {
  /** @scenario "Failed queries do not refuse an answer that holds a finding" */
  it("takes the finding though every query failed", () => {
    const finding = { title: "Cost doubled", body: "From 41 to 96 dollars.", tone: "bad" };

    expect(check({ calls: [errored()], findings: [finding] })).toMatchObject({
      ok: true,
      findings: [{ title: "Cost doubled" }],
    });
  });
});

describe("hasOnlyFailedReads", () => {
  it("answers true when the only read tried was a widget's and it failed", () => {
    expect(hasOnlyFailedReads({ parts: [errored(WIDGET_GET)] })).toBe(true);
  });

  it.each([
    ["no tool call", []],
    ["a command that is no read", [errored("ls /missing")]],
    ["the query language's reference", [errored("langwatch query schema --format json")]],
    ["a definition read and no query", [definitionRead()]],
    ["a query whose result a chain hid", [definitionRead(`${WIDGET_GET}; ${QUERY} | head`)]],
  ])("answers false for %s", (_what, parts) => {
    expect(hasOnlyFailedReads({ parts })).toBe(false);
  });
});
