/**
 * @vitest-environment node
 * How a run's reads ended, by its tool calls as Langy keeps them: a call that is one query ends
 * by its exit, and any other query couldn't be confirmed.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { describe, expect, it } from "vitest";

import { checkRunAnswer } from "../insight-daily-run-answer.rules.ts";
import { readsOfRun } from "../insight-daily-run-reads.rules.ts";

const QUERY =
  'langwatch query "SELECT count() AS n FROM trace_metrics" --projects p1 --format json';
const CSV_QUERY = 'langwatch query "SELECT count() FROM traces" --format csv';
const WIDGET_GET = "langwatch dashboard widget get dashboard-1 widget-cost --format json";
const ANALYTICS = "langwatch analytics query --metric total-cost --format json";
const FAILURE = JSON.stringify({ ok: false, error: { code: "internal", message: "boom" } });
const ROWS = JSON.stringify({ rows: [{ n: 41 }] });
const EXITED = "Command exited with code 1";
const TIMED_OUT = "Request timed out";

const call = ({ command, ...rest }: { command: string } & Record<string, unknown>) => ({
  type: "tool-bash",
  toolCallId: "call-1",
  input: { command },
  ...rest,
});
const errored = (command = QUERY, printed = FAILURE) =>
  call({ command, state: "output-error", errorText: `${printed}\n${EXITED}` });
const printed = (output: string, command = QUERY) =>
  call({ command, state: "output-available", output });
/** A call that ended with no exit: the tool timed out or killed it. */
const killed = (command = QUERY) =>
  call({ command, state: "output-error", errorText: "Command timed out after 120 seconds" });
/** A shell call Langy re-typed by its first command, keeping only that command's result. */
const retyped = ({ command, tool, state }: { command: string; tool: string; state: string }) => ({
  ...call({ command, state, ...(state === "output-error" ? { errorText: FAILURE } : {}) }),
  ...(state === "output-error" ? {} : { output: JSON.stringify({ kind: "json", payload: {} }) }),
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
const STORED = [{ id: "widget-cost", name: "Cost", queries: ["SELECT 1"] }];
const answerOf = ({
  calls,
  findings = [],
  widgets = STORED,
}: {
  calls: readonly unknown[];
  findings?: readonly unknown[];
  widgets?: typeof STORED;
}) => checkRunAnswer({ text: "", parts: [...calls, card(findings)], maxInsights: 3, widgets });
const check = (input: { calls: readonly unknown[]; findings?: readonly unknown[] }) => {
  const answer = answerOf(input);
  if (!answer.ok) return answer;
  const { queries: _queries, ...rest } = answer;
  return rest;
};
/** The queries an answer that passed counts: tried, failed, couldn't be confirmed. */
const countsOf = (calls: readonly unknown[]) => {
  const answer = answerOf({ calls });
  return answer.ok ? answer.queries : answer;
};
const counts = (tried: number, failed: number, unconfirmed: number) => ({
  tried,
  failed,
  unconfirmed,
});
const unknownTotal = (tried: number, failed: number, unconfirmed: number) => ({
  ...counts(tried, failed, unconfirmed),
  isTriedUnknown: true,
});

const REFUSED = { ok: false, reason: "bad_output" };
const QUIET = { ok: true, findings: [] };

describe("given an answer with no findings", () => {
  describe("when every query was its call's only command and failed", () => {
    /** @scenario "An empty answer from a run whose every query failed is refused" */
    it("refuses the answer", () => {
      expect(check({ calls: [errored(), errored()] })).toEqual(REFUSED);
    });

    /** @scenario "A widget's definition read does not stand in for its numbers" */
    it("refuses the answer when a widget's definition was read too", () => {
      expect(check({ calls: [definitionRead(), errored()] })).toEqual(REFUSED);
    });
  });

  describe("when a query failed and a later one ended well", () => {
    /** @scenario "A failed query followed by one that ran leaves a quiet day quiet" */
    it("takes the answer and counts one failed", () => {
      const calls = [errored(), printed(ROWS)];

      expect(check({ calls })).toEqual(QUIET);
      expect(countsOf(calls)).toEqual(counts(2, 1, 0));
    });
  });

  describe("when an analytics query followed a failed one", () => {
    /** @scenario "An analytics query counts as a query" */
    it("takes the answer when it ended well", () => {
      const kept = retyped({
        command: ANALYTICS,
        tool: "analytics.query",
        state: "output-available",
      });

      expect(check({ calls: [errored(), kept] })).toEqual(QUIET);
    });

    /** @scenario "An analytics query counts as a query" */
    it("refuses the answer when it failed too", () => {
      expect(check({ calls: [errored(), errored(ANALYTICS)] })).toEqual(REFUSED);
    });
  });

  describe("when the query is known by its command", () => {
    /** @scenario "A query is known by its command, not by an option's value" */
    it.each([
      ["help as an option's value", "langwatch analytics query --metric help --format json"],
      ["the root --json option first", 'langwatch --json query "SELECT 1"'],
    ])("refuses the answer when its only query failed, with %s", (_what, command) => {
      expect(check({ calls: [errored(command)] })).toEqual(REFUSED);
    });
  });
});

describe("given a call that is one query, alone or after silent setup", () => {
  /** @scenario "A query that ran alone ends by its call's exit, whatever it printed" */
  it.each([
    ["alone", QUERY],
    [
      "with brackets and a line break in its statement",
      'langwatch query "SELECT (1)\n< 2" --format csv',
    ],
    ["after cd", `cd /tmp && ${QUERY}`],
    ["after export and an assignment", `export A=1; B=2\n${QUERY}`],
    ["after a whole-line comment", `# Today's errors\n${QUERY}`],
    ["with its environment set before it", `cd /tmp; PATH=$PWD/bin:$PATH ${QUERY}`],
    ["with its environment set on its own line", `PATH=$PWD/bin:$PATH ${QUERY}`],
    ["after cd into a work folder by &&", `cd /tmp/run-1 && ${QUERY}`],
  ])("counts it by its exit, %s", (_what, command) => {
    expect(countsOf([printed(`${FAILURE}\nError: rows`, command)])).toEqual(counts(1, 0, 0));
    expect(check({ calls: [errored(command)] })).toEqual(REFUSED);
  });

  /** @scenario "A query that ran alone ends by its call's exit, whatever it printed" */
  it("refuses the answer when a comment came first and the query failed", () => {
    const command = `# Today's errors\n${QUERY}`;

    expect(countsOf([errored(command)])).toEqual(REFUSED);
    expect(readsOfRun({ parts: [errored(command)] }).queries).toEqual(counts(1, 1, 0));
  });

  /** @scenario "A query that ran alone ends by its call's exit, whatever it printed" */
  it("counts it as unconfirmed when cd joined by && failed silently", () => {
    const command = `cd /missing && ${QUERY}`;
    const failedSetup = errored(command, "cd: /missing: No such file or directory");

    expect(countsOf([failedSetup])).toEqual(counts(1, 0, 1));
    expect(countsOf([errored(command)])).toEqual(REFUSED);
  });

  /** @scenario "A query that ran alone ends by its call's exit, whatever it printed" */
  it("counts it as failed when cd joined by ; failed, for the exit is the query's", () => {
    const command = `cd /missing; ${QUERY}`;
    const failedSetup = errored(command, "cd: /missing: No such file or directory");

    expect(countsOf([failedSetup])).toEqual(REFUSED);
    expect(readsOfRun({ parts: [failedSetup] }).queries).toEqual(counts(1, 1, 0));
  });

  /** @scenario "A query beside other commands couldn't be confirmed" */
  it.each([
    ["set -e before cd", `set -e; cd x; ${QUERY}`],
    ["an export holding a capture", `export A=$(date +%F) && ${QUERY}`],
    ["an assignment holding a capture", `A=$(date +%F); ${QUERY}`],
    ["an assignment holding backticks", `A=\`date +%F\`; ${QUERY}`],
    ["a prefix holding a capture", `A=$(date +%F) ${QUERY}`],
    ["a prefix holding backticks", `A=\`date +%F\` ${QUERY}`],
  ])("counts it as unconfirmed on every exit, after %s", (_what, command) => {
    const endings = [
      printed(ROWS, command),
      errored(command),
      errored(command, "cd: x: No such file or directory"),
    ];

    for (const part of endings) {
      const { tried, failed, unconfirmed } = readsOfRun({ parts: [part] }).queries;

      expect([tried, failed, unconfirmed]).toEqual([1, 0, 1]);
    }
  });
});

describe("given a call that ended with no exit", () => {
  /** @scenario "A query whose call ended with no exit failed" */
  it.each([
    ["alone", QUERY],
    ["after silent setup", `cd /tmp && ${QUERY}`],
  ])("counts its only query, %s, as failed", (_what, command) => {
    expect(readsOfRun({ parts: [killed(command)] }).queries).toEqual(counts(1, 1, 0));
  });

  /** @scenario "A query whose call ended with no exit failed" */
  it("counts a query whose call never got a result as failed", () => {
    const pending = call({ command: QUERY, state: "input-available" });

    expect(readsOfRun({ parts: [pending] }).queries).toEqual(counts(1, 1, 0));
  });

  /** @scenario "A query whose call ended with no exit failed" */
  it.each([
    ["not the call's last command", `${QUERY}; echo done`],
    ["after another langwatch command", `langwatch trace get t1; ${QUERY}`],
  ])("counts a query %s as unconfirmed", (_what, command) => {
    expect(readsOfRun({ parts: [killed(command)] }).queries).toEqual(counts(1, 0, 1));
  });
});

describe("given a query beside other commands", () => {
  /** @scenario "A query beside other commands couldn't be confirmed" */
  it.each([
    ["two queries, the second timing out", `${QUERY}; ${QUERY}`, `${ROWS}\n${TIMED_OUT}`, 2],
    ["|| true", `${QUERY} || true`, TIMED_OUT, 1],
    ["a pipe", `${QUERY} | jq -r '.rows[].output'`, FAILURE, 1],
    ["a file printed first", `cat eval.json; ${CSV_QUERY}`, FAILURE, 1],
    ["--out", `${QUERY} --out /tmp/x.json`, FAILURE, 1],
    ["a redirect", `${QUERY} > /tmp/x.json`, FAILURE, 1],
    ["timeout", `timeout 60 ${QUERY}`, TIMED_OUT, 1],
    ["another langwatch command first", `langwatch trace get t1; ${CSV_QUERY}`, FAILURE, 1],
    ["a definition read", `${WIDGET_GET} && ${QUERY}`, FAILURE, 1],
  ])("counts each query as unconfirmed, with %s", (_what, command, output, tried) => {
    expect(countsOf([errored(command, output)])).toEqual(counts(tried, 0, tried));
    expect(countsOf([printed(output, command)])).toEqual(counts(tried, 0, tried));
  });
});

describe("given a call Langy re-typed by its first command", () => {
  /** @scenario "A query whose call Langy re-typed is judged by its command" */
  it("ends a call that is one query by its error state", () => {
    const failed = retyped({ command: ANALYTICS, tool: "analytics.query", state: "output-error" });

    expect(readsOfRun({ parts: [failed] }).queries).toEqual(counts(1, 1, 0));
  });

  /** @scenario "A query whose call Langy re-typed is judged by its command" */
  it.each([
    ["a trace read", `langwatch trace get t1; ${CSV_QUERY}`, "trace.get"],
    ["a JSON trace read", `langwatch trace get t1 --format json; ${QUERY}`, "trace.get"],
    [
      "the language's reference",
      `langwatch query schema --format json; ${QUERY} || true`,
      "query.schema",
    ],
  ])("counts the query after %s as unconfirmed, whatever it kept", (_what, command, tool) => {
    for (const state of ["output-error", "output-available"]) {
      const part = retyped({ command, tool, state });

      expect(readsOfRun({ parts: [part] })).toEqual({
        queries: counts(1, 0, 1),
        isEveryReadFailed: false,
      });
    }
  });
});

describe("given a call that may run more queries than it holds", () => {
  /** @scenario "A loop, a capture or a script may run more queries than it holds" */
  it.each([
    ["a loop", `for d in 1 2 3; do ${QUERY}; done`],
    ["a loop behind timeout", `for d in 1 2; do timeout 60 ${QUERY}; done`],
    ["a while loop", `while true; do ${QUERY} && break; done`],
    ["a capture", `R="$(${CSV_QUERY})"`],
    ["a bash -c script", `bash -c '${CSV_QUERY}'`],
  ])("counts one unconfirmed and no known total, in %s", (_what, command) => {
    const ended = errored(command, `${TIMED_OUT}\n${TIMED_OUT}\n${TIMED_OUT}`);

    expect(countsOf([ended])).toEqual(unknownTotal(1, 0, 1));
  });

  /** @scenario "A loop, a capture or a script may run more queries than it holds" */
  it.each([
    ["an echo", 'echo "langwatch query"'],
    ["a grep pattern", "grep 'langwatch query' notes.md"],
    ["a comment", `# ${QUERY}`],
    ["help", "langwatch query --help"],
    ["a comment's apostrophe before it", `cd /tmp # don't\n${QUERY}`],
  ])("counts one unconfirmed for a query named in %s", (_what, command) => {
    expect(readsOfRun({ parts: [errored(command)] }).queries).toEqual(unknownTotal(1, 0, 1));
  });

  /** @scenario "A loop, a capture or a script may run more queries than it holds" */
  it("counts none for the language's reference", () => {
    const part = errored("langwatch query schema --format json");

    expect(readsOfRun({ parts: [part] }).queries).toEqual(counts(0, 0, 0));
  });
});

describe("given any mix of queries and endings", () => {
  const joins = ["; ", " && ", " || ", "\n"];
  const shapes = [
    ...joins.map((join) => `${QUERY}${join}${QUERY}`),
    ...joins.map((join) => `langwatch trace get t1${join}${QUERY}`),
    QUERY,
    `for d in 1 2; do ${QUERY}; done`,
  ];
  const outputs = ["", FAILURE, ROWS, `${FAILURE}\n${ROWS}`, `${ROWS}\n${FAILURE}`];
  const ends = [
    (command: string, output: string) => printed(output, command),
    (command: string, output: string) => errored(command, output),
    (command: string) => killed(command),
  ];
  const cases = shapes.flatMap((command) =>
    outputs.flatMap((output) => ends.map((end) => [command, output, end] as const)),
  );

  /** @scenario "The counts always add up" */
  it.each(cases)("keeps the counts whole for %j printing %j", (command, output, end) => {
    const part = end(command, output);
    const { queries, isEveryReadFailed } = readsOfRun({ parts: [part] });
    const worked = queries.tried - queries.failed - queries.unconfirmed;

    expect(queries.tried).toBeGreaterThanOrEqual(1);
    expect(queries.unconfirmed).toBeGreaterThanOrEqual(0);
    expect(worked).toBeGreaterThanOrEqual(0);
    expect(isEveryReadFailed ? queries.failed : queries.tried).toBe(queries.tried);
    expect(isEveryReadFailed && queries.isTriedUnknown).not.toBe(true);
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

describe("given a board none of whose widgets stores a query", () => {
  /** @scenario "A board with no stored query needs no query" */
  it("keeps no counts for a run that tried no query", () => {
    const widgets = [{ id: "widget-text", name: "Notes", queries: [] }];

    expect(answerOf({ calls: [], widgets })).toEqual(QUIET);
    expect(answerOf({ calls: [] })).toEqual({ ...QUIET, queries: counts(0, 0, 0) });
  });
});

describe("readsOfRun", () => {
  it("refuses when the only read tried was a widget's and it failed", () => {
    expect(readsOfRun({ parts: [errored(WIDGET_GET)] }).isEveryReadFailed).toBe(true);
  });

  it.each([
    ["no tool call", []],
    ["a command that is no read", [errored("ls /missing")]],
    ["the query language's reference", [errored("langwatch query schema --format json")]],
    ["a definition read and no query", [definitionRead()]],
    ["a query a chain hid", [definitionRead(`${WIDGET_GET}; ${QUERY} | head`)]],
  ])("does not refuse for %s", (_what, parts) => {
    expect(readsOfRun({ parts }).isEveryReadFailed).toBe(false);
  });
});

describe("given a query wrapped over lines", () => {
  const WRAPPED = 'langwatch query "SELECT count() FROM traces" \\\n  --format json';

  /** @scenario "A query wrapped with a line continuation ends by its call's exit" */
  it.each([
    ["exited 0", printed(ROWS, WRAPPED), counts(1, 0, 0)],
    ["exited 1", errored(WRAPPED), counts(1, 1, 0)],
    ["timed out", killed(WRAPPED), counts(1, 1, 0)],
  ])("counts the query by its exit when it %s", (_end, part, expected) => {
    expect(readsOfRun({ parts: [part] }).queries).toEqual(expected);
  });

  const notJoined = [
    ["inside single quotes", "langwatch query 'SELECT count() \\\n FROM traces' --format json"],
    ["after an escaped backslash", 'langwatch query "SELECT 1" \\\\\n--format json'],
    ["followed by a space", 'langwatch query "SELECT 1" \\ \n--format json'],
    ["inside a comment", 'langwatch query "SELECT 1" # wrapped \\\n--format json'],
  ];

  /** @scenario "A backslash the shell does not join never turns a query's outcome round" */
  it.each(notJoined)("never counts a worked query failed when the backslash is %s", (_c, cmd) => {
    expect(readsOfRun({ parts: [printed(ROWS, cmd)] }).queries.failed).toBe(0);
  });

  /** @scenario "A backslash the shell does not join never turns a query's outcome round" */
  it.each(notJoined)("never counts a failed query worked when the backslash is %s", (_c, cmd) => {
    const { tried, failed, unconfirmed } = readsOfRun({ parts: [errored(cmd)] }).queries;

    expect(tried - failed - unconfirmed).toBe(0);
  });

  describe("when every query of the run is unconfirmed", () => {
    /** @scenario "A run that confirmed no query never reads as a quiet day" */
    it("takes the answer with no query confirmed, so its words say none was", () => {
      const calls = notJoined.slice(1).map(([, command]) => errored(command));

      expect(check({ calls })).toEqual(QUIET);
      expect(countsOf(calls)).toEqual(counts(3, 0, 3));
    });
  });
});

describe("given a query named once that may run several times or not at all", () => {
  const SQL = 'langwatch query "SELECT 1" --format json';
  const endings = [
    ["exit 0", (command: string) => printed(ROWS, command)],
    ["exit 1", (command: string) => errored(command)],
    ["no exit", (command: string) => killed(command)],
  ] as const;
  const shapes = [
    ["a loop", `for d in 1 2; do ${SQL}; done`],
    ["xargs", `echo p1 | xargs -I{} ${SQL} --projects {}`],
    ["a function", `f() { ${SQL}; }`],
    ["an if", `if [ -d /tmp ]; then ${SQL}; fi`],
    ["||", `cd /tmp || ${SQL}`],
    ["a capture", `echo "$(${SQL})"`],
    ["exit first", `exit 0\n${SQL}`],
    ["return first", `return 0; ${SQL}`],
    ["the background", `${SQL} &`],
    ["an alias first", `alias langwatch=echo\n${SQL}`],
    ["eval", `eval '${SQL}'`],
    ["a here-document", `cat <<EOF\n${SQL}\nEOF`],
    ["two comments with apostrophes", `${SQL} # today's traces\n${SQL} # today's cost`],
    ["an apostrophe in the first comment", `${SQL} # today's traces\n${SQL} # the cost`],
    ["an apostrophe in the second comment", `${SQL} # the traces\n${SQL} # today's cost`],
  ];
  const cases = shapes.flatMap(([shape, command]) =>
    endings.map(([ending, end]) => [shape, ending, end(command ?? "")] as const),
  );

  /** @scenario "A query beside other commands couldn't be confirmed" */
  it.each(cases)("counts each query as unconfirmed with %s, ending in %s", (_s, _e, part) => {
    const { tried, failed, unconfirmed } = readsOfRun({ parts: [part] }).queries;

    expect(tried).toBeGreaterThan(0);
    expect([failed, unconfirmed]).toEqual([0, tried]);
  });
});
