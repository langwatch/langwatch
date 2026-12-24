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
const CHAIN = `${QUERY}; ${QUERY}`;
const LOOP = `for day in 1 2; do\n${QUERY} --param day=$day\ndone`;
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
/** A shell call Langy re-typed by its first command, which kept only that command's failure. */
const typedFailure = ({ command, tool }: { command: string; tool: string }) => ({
  ...call({ command, state: "output-error", errorText: FAILURE }),
  type: `tool-langwatch.${tool}`,
});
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
}) => {
  const answer = checkRunAnswer({
    text: "",
    parts: [...calls, card(findings)],
    maxInsights: 3,
    widgets: [],
  });
  if (!answer.ok) return answer;
  const { queries: _queries, ...rest } = answer;
  return rest;
};
/** The queries an answer that passed counts, kept apart: tried, failed, couldn't be confirmed. */
const countsOf = (calls: readonly unknown[]) => {
  const answer = checkRunAnswer({
    text: "",
    parts: [...calls, card([])],
    maxInsights: 3,
    widgets: [],
  });
  return answer.ok ? answer.queries : answer;
};
const CSV_QUERY =
  'langwatch query "SELECT message FROM traces WHERE length(message) > 0" --projects p1 --format csv';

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
      ["an error document with its keys in another order", '{"error":{"code":"x"},"ok":false}'],
      ["an indented error document", JSON.stringify(JSON.parse(FAILURE), null, 2)],
      ["a failure kept as text", JSON.stringify({ kind: "text", text: `${BANNER}\n${FAILURE}` })],
    ])("refuses the answer when an ordinary result holds %s", (_what, output) => {
      expect(check({ calls: [printed(output, `${QUERY} || true`)] })).toEqual(REFUSED);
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
      ).toEqual(QUIET);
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

describe("given an answer with no findings, from a query hidden from the check", () => {
  describe("when the clean-up kept only the failure of a call's first command", () => {
    /** @scenario "A query whose result the clean-up dropped leaves a quiet day quiet" */
    it.each([
      ["an analytics query", ANALYTICS, "analytics.query"],
      ["a widget read", WIDGET_GET, "dashboard.widget"],
    ])("takes the answer when %s failed before a query", (_what, first, tool) => {
      expect(check({ calls: [typedFailure({ command: `${first}; ${QUERY}`, tool })] })).toEqual(
        QUIET,
      );
    });

    /** @scenario "A query whose result the clean-up dropped leaves a quiet day quiet" */
    it("takes the answer when a query followed another langwatch command that ran", () => {
      expect(check({ calls: [errored(), definitionRead(`${WIDGET_GET}; ${QUERY}`)] })).toEqual(
        QUIET,
      );
    });

    /** @scenario "A query whose result the clean-up dropped leaves a quiet day quiet" */
    it("refuses the answer when the failed command was the call's only one", () => {
      expect(
        check({ calls: [typedFailure({ command: ANALYTICS, tool: "analytics.query" })] }),
      ).toEqual(REFUSED);
    });
  });

  describe("when a failed query was followed by one that ran", () => {
    /** @scenario "A query in a loop, behind timeout or inside an if counts as a query" */
    it.each([
      ["a one-line loop", `for day in 1 2; do ${QUERY} --param day=$day; done`],
      ["timeout", `timeout 60 ${QUERY}`],
      ["an if", `if ${QUERY} > /tmp/day.json; then cat /tmp/day.json; fi`],
    ])("takes the answer when the good one ran in %s", (_what, command) => {
      expect(check({ calls: [errored(), printed(ROWS, command)] })).toEqual(QUIET);
    });
  });
});

describe("given an answer with no findings, from a run whose every query failed", () => {
  /** @scenario "A query is known by its command, not by an option's value" */
  it.each([
    ["a help word as an option's value", `${QUERY} --project help`],
    ["the root --json option before the command", 'langwatch --json rows query "SELECT 1"'],
  ])("refuses the answer for %s", (_what, command) => {
    expect(check({ calls: [errored(command)] })).toEqual(REFUSED);
  });

  /** @scenario "A query is known by its command, not by an option's value" */
  it("refuses the answer when an analytics query asked for a metric named help", () => {
    const command = "langwatch analytics query --metric help --format json";

    expect(check({ calls: [errored(), errored(command)] })).toEqual(REFUSED);
  });

  /** @scenario "A query is known by its command, not by an option's value" */
  it("refuses the answer when the root --json option came before the query with no fields", () => {
    const command = 'langwatch --json query "SELECT 1"';

    expect(check({ calls: [errored(command)] })).toEqual(REFUSED);
    expect(
      countsOf([call({ command, state: "output-error", errorText: "error: unknown command" })]),
    ).toEqual(REFUSED);
  });

  /** @scenario "A loop's queries are counted without guessing how many ran" */
  it("takes the answer when a filter stood between the loop's queries and the output", () => {
    const command = `for day in 1 2; do ${QUERY} --param day=$day | head -c 4000; done`;
    const calls = [printed(`${FAILURE}\n${FAILURE}`, command)];

    expect(check({ calls })).toEqual(QUIET);
    expect(countsOf(calls)).toEqual({ tried: 1, failed: 0, unconfirmed: 1, isTriedUnknown: true });
  });

  /** @scenario "A query in a loop, behind timeout or inside an if counts as a query" */
  it("refuses the answer when every query of a loop printed its failure", () => {
    const command = `for day in 1 2; do ${QUERY} --param day=$day; done`;
    const calls = [printed(`${BANNER}\n${FAILURE}\n${HEADLINE}\n${FAILURE}`, command)];

    expect(check({ calls })).toEqual(REFUSED);
  });
});

describe("given results that hold error text", () => {
  /** @scenario "Error text in a query's results is no failed query" */
  it.each([
    [
      "CSV rows",
      "message\nError: upstream timeout\nFailed to run query on retry",
      `${CSV_QUERY} | head`,
    ],
    [
      "jq output",
      "Error: upstream timeout\nFailed to run query on retry",
      `${QUERY} | jq -r '.rows[].message'`,
    ],
    [
      "the CLI's error line through a pipe",
      "Error: The statement could not be parsed",
      `${QUERY} 2>&1 | head`,
    ],
    [
      "the headline a filter left",
      "null\nFailed to run statement: it could not be parsed",
      `${QUERY} | jq .rows`,
    ],
  ])("counts %s as a query that couldn't be confirmed", (_what, output, command) => {
    expect(check({ calls: [printed(output, command)] })).toEqual(QUIET);
    expect(countsOf([printed(output, command)])).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });

  /** @scenario "Error text in a query's results is no failed query" */
  it("counts a plain query that ended well as worked, whatever its rows say", () => {
    const calls = [printed("message\nError: upstream timeout\nFailed to run query", CSV_QUERY)];

    expect(countsOf(calls)).toEqual({ tried: 1, failed: 0, unconfirmed: 0 });
  });

  /** @scenario "Error text in a query's results is no failed query" */
  it("counts an error document cut short as a query that couldn't be confirmed", () => {
    const calls = [printed(`${BANNER}\n${FAILURE.slice(0, 60)}`, `${QUERY} | head -c 60`)];

    expect(countsOf(calls)).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });
});

describe("given a loop where one query failed and the next ran", () => {
  const loop = (query: string) => `for day in 1 2; do ${query} --param day=$day; done`;
  const PERIODS = JSON.stringify({ currentPeriod: [{ date: 1, cost: 41 }], previousPeriod: [] });

  /** @scenario "A failed query in a loop, then one that ran, is counted apart" */
  it.each([
    [
      "langwatch query, JSON",
      QUERY,
      `${FAILURE}\n${ROWS}`,
      { tried: 2, failed: 1, unconfirmed: 0 },
    ],
    [
      "analytics query, JSON",
      ANALYTICS,
      `${FAILURE}\n${PERIODS}`,
      { tried: 2, failed: 1, unconfirmed: 0 },
    ],
    [
      "langwatch query, CSV",
      CSV_QUERY,
      `${FAILURE}\nmessage\nfine`,
      { tried: 2, failed: 1, unconfirmed: 1, isTriedUnknown: true },
    ],
    [
      "analytics query, a table",
      "langwatch analytics query --metric total-cost",
      `${FAILURE}\nCurrent Period:\n  cost: 41`,
      { tried: 2, failed: 1, unconfirmed: 1, isTriedUnknown: true },
    ],
  ])("takes the answer and counts the failure for %s", (_what, query, output, counts) => {
    expect(check({ calls: [printed(output, loop(query))] })).toEqual(QUIET);
    expect(countsOf([printed(output, loop(query))])).toEqual(counts);
  });

  /** @scenario "A query in a loop, behind timeout or inside an if counts as a query" */
  it("refuses the answer when both failed", () => {
    expect(countsOf([printed(`${FAILURE}\n${FAILURE}`, loop(QUERY))])).toEqual(REFUSED);
  });
});

describe("given a run's queries", () => {
  /** @scenario "A shell call that ran several queries read the day when one of them ran" */
  it("counts the queries that printed their document, so a chain stopped by a failure is refused", () => {
    const stopped = call({
      command: `${QUERY} && ${QUERY}`,
      state: "output-error",
      errorText: FAILURE,
    });

    expect(check({ calls: [stopped] })).toEqual(REFUSED);
    expect(countsOf([printed(`${FAILURE}\n${ROWS}`, `${QUERY}; ${QUERY}`)])).toEqual({
      tried: 2,
      failed: 1,
      unconfirmed: 0,
    });
  });

  /** @scenario "A failed query in a loop, then one that ran, is counted apart" */
  it("counts every call's queries together", () => {
    const calls = [errored(), printed(ROWS), printed("41", `${QUERY} | jq .rows[0].n`)];

    expect(countsOf(calls)).toEqual({ tried: 3, failed: 1, unconfirmed: 1 });
  });
});

describe("given a query whose statement holds shell characters inside its quotes", () => {
  const S = 'langwatch query "SELECT count() FROM traces WHERE cost > 0\n  AND n < 9"';

  /** @scenario "A query that ran alone ends by its call's exit, whatever its statement holds" */
  it("counts it as worked when it ended well", () => {
    expect(countsOf([printed("n\n41", `${S} --format csv`)])).toEqual({
      tried: 1,
      failed: 0,
      unconfirmed: 0,
    });
  });

  /** @scenario "A query that ran alone ends by its call's exit, whatever its statement holds" */
  it.each([
    ["CSV", `${S} --format csv`],
    ["JSON", `${S} --format json`],
  ])("refuses the answer when it ended in an error, as %s", (_what, command) => {
    const timedOut = call({ command, state: "output-error", errorText: "Request timed out" });

    expect(check({ calls: [timedOut] })).toEqual(REFUSED);
  });

  /** @scenario "A query that ran alone ends by its call's exit, whatever its statement holds" */
  it("counts a capture inside double quotes as no plain query", () => {
    const command = `langwatch query "SELECT $(cat /tmp/day.sql)" --format csv`;

    expect(countsOf([printed("n\n41", command)])).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });
});

describe("given a query after silent setup", () => {
  const S = 'langwatch query "SELECT count() FROM traces"';
  const FAILED_503 = "Error: Failed to run statement: 503 Service Unavailable";
  const ended = (command: string, errorText: string) =>
    call({ command, state: "output-error", errorText });

  /** @scenario "A query after silent setup ends by its call's exit" */
  it.each([
    ["cd then ;", `cd /work; ${S}`],
    ["cd then &&", `cd /work && ${S}`],
    ["export then ;", `export LANGWATCH_PROJECT=p1; ${S}`],
    ["an assignment and set on their own lines", `set -e\nDAY=1\n${S}`],
  ])("refuses the answer when the query failed, after %s", (_what, command) => {
    expect(check({ calls: [ended(command, FAILED_503)] })).toEqual(REFUSED);
  });

  /** @scenario "A query after silent setup ends by its call's exit" */
  it("counts it as worked when the call ended well", () => {
    expect(countsOf([printed("n\n41", `cd /work; ${S}`)])).toEqual({
      tried: 1,
      failed: 0,
      unconfirmed: 0,
    });
  });

  /** @scenario "A query after silent setup ends by its call's exit" */
  it("counts the query as unconfirmed when only the setup before && printed a failure", () => {
    const calls = [ended(`cd /missing && ${S}`, "cd: /missing: No such file or directory")];

    expect(countsOf(calls)).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });

  /** @scenario "A query after silent setup ends by its call's exit" */
  it.each([
    ["setup joined by ||", `cd /work || exit 1; ${S}`],
    ["a command after the query", `cd /work; ${S}; echo done`],
  ])("leaves the query unconfirmed for %s", (_what, command) => {
    expect(countsOf([ended(command, FAILED_503)])).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });
});

describe("given another command beside the query", () => {
  /** @scenario "Another command's failure is not charged to a query" */
  it("takes the answer when a langwatch command before the query failed", () => {
    const command = `langwatch trace get t1; ${CSV_QUERY}`;

    expect(check({ calls: [printed(`${FAILURE}\nmessage\nfine`, command)] })).toEqual(QUIET);
  });

  /** @scenario "Another command's failure is not charged to a query" */
  it("refuses the answer when the document after the reference's is the query's failure", () => {
    const command = `langwatch query schema --format json; ${QUERY} || true`;
    const schema = JSON.stringify({ tables: [{ name: "traces" }] });

    expect(check({ calls: [printed(`${schema}\n${FAILURE}`, command)] })).toEqual(REFUSED);
  });
});

describe("given results that read as a failure", () => {
  /** @scenario "Results that read as a failure are no failed query" */
  it.each([
    ["a filter's output", `${QUERY} | jq -r '.rows[].output'`, FAILURE],
    ["a file another command printed", `cat eval.json; ${CSV_QUERY}`, `${FAILURE}\nmessage`],
  ])("counts the query behind %s as unconfirmed", (_what, command, output) => {
    expect(check({ calls: [printed(output, command)] })).toEqual(QUIET);
    expect(countsOf([printed(output, command)])).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });

  /** @scenario "Results that read as a failure are no failed query" */
  it("counts a plain query that ended well as worked, though a row reads as a failure", () => {
    const command = 'langwatch query "SELECT output FROM traces" --format jsonl';

    expect(countsOf([printed(`${FAILURE}\n{"output":"fine"}`, command)])).toEqual({
      tried: 1,
      failed: 0,
      unconfirmed: 0,
    });
  });
});

describe("given a query whose output was sent elsewhere", () => {
  /** @scenario "A query whose output went elsewhere couldn't be confirmed" */
  it("counts the one written to a file as unconfirmed", () => {
    const command = `${QUERY}; ${QUERY} --out /tmp/day.json`;

    expect(countsOf([printed(FAILURE, command)])).toEqual({ tried: 2, failed: 1, unconfirmed: 1 });
  });

  /** @scenario "A query whose output went elsewhere couldn't be confirmed" */
  it("counts a redirected one as unconfirmed", () => {
    expect(countsOf([errored(`${QUERY} > /tmp/day.json`)])).toEqual({
      tried: 1,
      failed: 0,
      unconfirmed: 1,
    });
  });
});

describe("given a query the reader cannot place", () => {
  /** @scenario "A query the reader cannot place couldn't be confirmed" */
  it.each([
    ["a quoted capture", `R="$(${QUERY})"; echo "$R"`],
    ["a script handed to bash -c", `bash -c '${QUERY}'`],
  ])("counts %s as one unconfirmed query", (_what, command) => {
    expect(countsOf([errored(command)])).toEqual({ tried: 1, failed: 0, unconfirmed: 1 });
  });

  /** @scenario "A query the reader cannot place couldn't be confirmed" */
  it.each([
    ["an echo", 'echo "langwatch query"'],
    ["a grep pattern", "grep -c 'langwatch query' notes.md"],
    ["a comment", `# R="$(${QUERY})"\nls`],
    ["help", 'R="$(langwatch query --help)"'],
  ])("counts no query for %s", (_what, command) => {
    expect(countsOf([printed("", command)])).toEqual({ tried: 0, failed: 0, unconfirmed: 0 });
  });
});

describe("given a loop whose number of queries is not known", () => {
  /** @scenario "A loop's queries are counted without guessing how many ran" */
  it("counts the failures it printed and says the total is not known", () => {
    const command = `for day in 1 2 3; do ${CSV_QUERY} --param day=$day; done`;
    const calls = [printed(`${FAILURE}\n${FAILURE}\nmessage\nfine`, command)];

    expect(check({ calls })).toEqual(QUIET);
    expect(countsOf(calls)).toEqual({ tried: 3, failed: 2, unconfirmed: 1, isTriedUnknown: true });
  });

  /** @scenario "A loop's queries are counted without guessing how many ran" */
  it("counts a JSON loop of queries by its documents", () => {
    const command = `for day in 1 2 3; do ${QUERY} --param day=$day; done`;
    const calls = [printed(`${FAILURE}\n${ROWS}\n${ROWS}`, command)];

    expect(countsOf(calls)).toEqual({ tried: 3, failed: 1, unconfirmed: 0 });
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
    ["a query asking for its own help", [errored(`${QUERY} --help`)]],
    ["a definition read and no query", [definitionRead()]],
    ["a query whose result a chain hid", [definitionRead(`${WIDGET_GET}; ${QUERY} | head`)]],
  ])("answers false for %s", (_what, parts) => {
    expect(hasOnlyFailedReads({ parts })).toBe(false);
  });
});
