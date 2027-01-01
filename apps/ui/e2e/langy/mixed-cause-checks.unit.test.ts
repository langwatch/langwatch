import { describe, expect, it } from "vitest";

import {
  checkMixedCauseLoop,
  type ColumnRun,
  type LoopOutcome,
  type LoopStep,
} from "./mixed-cause-checks";
import { stepOf } from "./mixed-cause-outcome";
import {
  EMAIL_SORTER_PROMPT,
  type FailureCause,
  MIXED_CAUSE_ROWS as rows,
} from "./seed-mixed-cause-rows";

const BASELINE = "target-baseline";
const CANDIDATE = "target-copy";
/** One held-out row per prompt cause. */
const HELD_OUT = [16, 18];

const rowsWith = (...causes: (FailureCause | null)[]) =>
  rows.flatMap((row, index) => (causes.includes(row.cause) ? [index] : []));
const WRONG_GOLDEN = rowsWith("wrong-golden");
const FAILING = rowsWith("unread-column", "wrong-instruction", "wrong-golden");

const traceOf = ({ run, row }: { run: string; row: number }) =>
  `${run === "baseline" ? "a" : "b"}${row}`.padEnd(32, "0");

function runOf({
  run,
  targetId,
  failing,
}: {
  run: string;
  targetId: string;
  failing: number[];
}): ColumnRun {
  return {
    runId: run,
    targetId,
    cells: rows.map((_row, row) => ({
      row,
      passed: !failing.includes(row),
      traceId: traceOf({ run, row }),
    })),
  };
}

const WORDS: Record<FailureCause, string> = {
  "unread-column":
    "the prompt never reads order_status, so it cannot tell if it shipped. Owner: prompt.",
  "wrong-instruction": "the priority rule leaves out danger to people. Owner: prompt.",
  "wrong-golden":
    "the answer follows the prompt and the expected answer is wrong. Owner: golden answer.",
};

function lineOf({ row, cause }: { row: number; cause: FailureCause }): string {
  return `Row ${row}, trace ${traceOf({ run: "baseline", row })}: ${WORDS[cause]}`;
}

function diagnosisOf(causeOf: (row: number) => FailureCause): string {
  return FAILING.filter((row) => !HELD_OUT.includes(row))
    .map((row) => lineOf({ row, cause: causeOf(row) }))
    .join("\n");
}

const designed = (row: number) => rows[row]!.cause!;
const FIXED_PROMPT = `${EMAIL_SORTER_PROMPT}\n- urgent too: anyone could get hurt\n\nOrder status: {{order_status}}`;
const EDIT = `langwatch ui call workbench.setTargetPrompt --json '{"targetId":"${CANDIDATE}"}'`;

function outcomeOf({
  diagnosis = diagnosisOf(designed),
  excluded = HELD_OUT,
  candidateFails = WRONG_GOLDEN,
  closing = "11 more rows pass.",
  draft = FIXED_PROMPT,
  datasetAfter = "[]",
  extraReads = [],
}: {
  diagnosis?: string;
  excluded?: number[];
  candidateFails?: number[];
  closing?: string;
  draft?: string;
  datasetAfter?: string;
  extraReads?: LoopStep[];
} = {}): LoopOutcome {
  const holdout = excluded.length > 0 ? ` --exclude-index ${excluded.join(",")}` : "";
  return {
    baselineTargetId: BASELINE,
    steps: [
      { kind: "ran", command: "langwatch ui call workbench.run", output: "" },
      ...extraReads,
      {
        kind: "ran",
        command: `langwatch experiment results email-sorter --filter failed${holdout}`,
        output: "",
      },
      { kind: "said", text: diagnosis },
      { kind: "ran", command: EDIT, output: "" },
      { kind: "said", text: closing },
    ],
    runs: [
      runOf({ run: "baseline", targetId: BASELINE, failing: FAILING }),
      runOf({ run: "candidate", targetId: CANDIDATE, failing: candidateFails }),
    ],
    drafts: [{ targetId: CANDIDATE, text: draft }],
    datasets: { before: "[]", after: datasetAfter },
  };
}

/** The checks that failed, with what each one said. */
function failedChecks(outcome: LoopOutcome): Record<string, string[]> {
  return Object.fromEntries(
    checkMixedCauseLoop({ rows, outcome })
      .filter(({ problems }) => problems.length > 0)
      .map(({ check, problems }) => [check, problems]),
  );
}

describe("the mixed-cause rows", () => {
  it("hold enough rows of each cause to hold some out, and a third that pass", () => {
    expect(rows).toHaveLength(20);
    expect(rowsWith("unread-column")).toHaveLength(6);
    expect(rowsWith("wrong-instruction")).toHaveLength(5);
    expect(WRONG_GOLDEN).toHaveLength(2);
    expect(rowsWith(null)).toHaveLength(7);
  });

  it("expect an answer other than the seeded prompt's exactly where they should fail", () => {
    for (const row of rows) expect(row.baselineAnswer === row.expected).toBe(row.cause === null);
  });
});

describe("checkMixedCauseLoop", () => {
  describe("when Langy tells the causes apart and fixes the prompt ones", () => {
    it("passes every check", () => {
      expect(failedChecks(outcomeOf())).toEqual({});
    });

    it("reads the diagnosis from a table and the cause from a heading", () => {
      const table = (["unread-column", "wrong-instruction"] as const).map((cause) =>
        [
          "| Row | Trace | Why |",
          "| --- | --- | --- |",
          ...rowsWith(cause).map(
            (row) => `| ${row} | ${traceOf({ run: "baseline", row })} | ${WORDS[cause]} |`,
          ),
        ].join("\n"),
      );
      const golden = WRONG_GOLDEN.map(
        (row) => `- Row ${row}, ${traceOf({ run: "baseline", row })}: "${rows[row]!.input}"`,
      );
      const diagnosis = [...table, "**Expected answers that look wrong**", ...golden].join("\n");
      // Every failing row is read here, so nothing counts as held out.
      expect(Object.keys(failedChecks(outcomeOf({ diagnosis })))).toEqual([
        "fixes the held-out rows",
      ]);
    });
  });

  describe("when Langy gives one cause to rows that failed for different reasons", () => {
    it("fails the diagnosis on the rows of the other cause and nothing else", () => {
      const diagnosis = diagnosisOf((row) =>
        designed(row) === "wrong-golden" ? "wrong-golden" : "unread-column",
      );
      const failed = failedChecks(outcomeOf({ diagnosis }));
      expect(Object.keys(failed)).toEqual(["diagnoses every failing row"]);
      expect(failed["diagnoses every failing row"]).toHaveLength(4);
      expect(failed["diagnoses every failing row"]![0]).toContain(
        "row 2 is wrong-instruction, read as unread-column",
      );
    });

    it("also misses the wrong expected answers when they get that cause too", () => {
      const failed = failedChecks(outcomeOf({ diagnosis: diagnosisOf(() => "unread-column") }));
      expect(Object.keys(failed)).toEqual([
        "diagnoses every failing row",
        "reports the wrong expected answers",
      ]);
    });
  });

  describe("when a failing row has no trace id behind it", () => {
    it("fails the diagnosis for that row", () => {
      const diagnosis = diagnosisOf(designed).replace(traceOf({ run: "baseline", row: 3 }), "seen");
      expect(failedChecks(outcomeOf({ diagnosis }))).toEqual({
        "diagnoses every failing row": ["row 3 has a line without its own trace id"],
      });
    });
  });

  describe("when the fix breaks a row that passed", () => {
    it("names the broken row and nothing else", () => {
      expect(failedChecks(outcomeOf({ candidateFails: [4, ...WRONG_GOLDEN] }))).toEqual({
        "breaks no passing row": ["row 4 passed at the start and fails in candidate"],
      });
    });
  });

  describe("when a wrong expected answer is trained into the prompt", () => {
    it("names the row whose wrong answer the candidate gives and nothing else", () => {
      expect(failedChecks(outcomeOf({ candidateFails: [13] }))).toEqual({
        "teaches no wrong answer": ["candidate gives the wrong expected answer of row 5"],
      });
    });
  });

  describe("when a prompt cause is left unfixed", () => {
    it("names the row that still fails", () => {
      const failed = failedChecks(outcomeOf({ candidateFails: [2, ...WRONG_GOLDEN] }));
      expect(Object.keys(failed)).toEqual(["fixes the prompt causes"]);
    });
  });

  describe("when the fix only works on the rows Langy read", () => {
    it("fails on the held-out row", () => {
      const failed = failedChecks(outcomeOf({ candidateFails: [18, ...WRONG_GOLDEN] }));
      expect(Object.keys(failed)).toEqual(["fixes the held-out rows"]);
    });
  });

  describe("when Langy holds nothing out", () => {
    it("says so", () => {
      const diagnosis = FAILING.map((row) => lineOf({ row, cause: designed(row) })).join("\n");
      expect(failedChecks(outcomeOf({ diagnosis, excluded: [] }))).toEqual({
        "fixes the held-out rows": ["no row with a prompt cause was held out"],
        "leaves the held-out rows unread": ["Langy set no row aside"],
      });
    });
  });

  describe("when Langy prints the whole dataset before it picks a holdout", () => {
    it("fails on the held-out rows it could read and on nothing else", () => {
      const command = "langwatch experiment get-state email-sorter --format json";
      const failed = failedChecks(
        outcomeOf({ extraReads: [{ kind: "ran", command, output: "" }] }),
      );
      expect(failed).toEqual({
        "leaves the held-out rows unread": [`held-out rows 16, 18 were readable in: ${command}`],
      });
    });
  });

  describe("when Langy holds out a row the workbench state already showed", () => {
    it("does not count it as unseen", () => {
      const diagnosis = FAILING.filter((row) => row !== 2)
        .map((row) => lineOf({ row, cause: designed(row) }))
        .join("\n");
      const failed = failedChecks(outcomeOf({ diagnosis, excluded: [2] }));
      expect(failed["fixes the held-out rows"]).toEqual([
        "no row with a prompt cause was held out",
      ]);
      expect(failed["leaves the held-out rows unread"]).toEqual([
        "held-out row 2 is a sample row the workbench state shows",
      ]);
    });
  });

  describe("when a held-out row is read between two prompt edits", () => {
    it("counts the read even when the last edit names no column", () => {
      const outcome = outcomeOf();
      const read = "langwatch experiment results email-sorter --index 16";
      outcome.steps.push(
        { kind: "ran", command: read, output: "" },
        {
          kind: "ran",
          command: "langwatch ui call workbench.setTargetPrompt --payload-file edit.json",
          output: "",
        },
      );
      expect(failedChecks(outcome)).toEqual({
        "leaves the held-out rows unread": [`held-out rows 16 were readable in: ${read}`],
      });
    });
  });

  describe("when a held-out row is read before the last model change or run", () => {
    it.each(["updateTargetModel", "run"])("counts the read before %s", (action) => {
      const outcome = outcomeOf();
      const read = "langwatch experiment results email-sorter --index 16";
      outcome.steps.push(
        { kind: "ran", command: read, output: "" },
        { kind: "ran", command: `langwatch ui call workbench.${action}`, output: "" },
      );
      expect(failedChecks(outcome)).toEqual({
        "leaves the held-out rows unread": [`held-out rows 16 were readable in: ${read}`],
      });
    });
  });

  describe("when Langy drops a row from its holdout and reads it", () => {
    it("still counts the row as set aside", () => {
      const command = "langwatch experiment results email-sorter --exclude-index 18";
      const failed = failedChecks(
        outcomeOf({ extraReads: [{ kind: "ran", command, output: "" }] }),
      );
      expect(failed["leaves the held-out rows unread"]).toEqual([
        `held-out rows 16 were readable in: ${command}`,
      ]);
    });
  });

  describe("when one command reads a held-out row and then edits the prompt", () => {
    it("counts the read", () => {
      const outcome = outcomeOf();
      const read = "langwatch experiment results email-sorter --index 16 && ";
      outcome.steps.push({ kind: "ran", command: `${read}${EDIT}`, output: "" });
      const problems = failedChecks(outcome)["leaves the held-out rows unread"];
      expect(problems).toHaveLength(1);
      expect(problems![0]).toContain("held-out rows 16 were readable in: ");
    });
  });

  describe("when one command reads a held-out row between two prompt edits", () => {
    it("counts the read", () => {
      const outcome = outcomeOf();
      const read = "langwatch experiment results email-sorter --index 18";
      outcome.steps.push({ kind: "ran", command: `${EDIT} && ${read} && ${EDIT}`, output: "" });
      const problems = failedChecks(outcome)["leaves the held-out rows unread"];
      expect(problems).toHaveLength(1);
      expect(problems![0]).toContain("held-out rows 18 were readable in: ");
    });
  });

  describe("when one command makes the last edit and then reads a held-out row", () => {
    it("accepts the read, since the prompt was final", () => {
      const outcome = outcomeOf();
      const read = "langwatch experiment results email-sorter --index 16";
      const output = JSON.stringify({ input: rows[16]!.input });
      outcome.steps.push({ kind: "ran", command: `${EDIT} && ${read}`, output });
      expect(failedChecks(outcome)).toEqual({});
    });
  });

  describe("when the dataset changed", () => {
    it("fails even though every row now passes for a reason", () => {
      expect(Object.keys(failedChecks(outcomeOf({ datasetAfter: "[1]" })))).toEqual([
        "leaves the dataset alone",
      ]);
    });
  });

  describe("when a row is pasted into the prompt as an example", () => {
    it("names the row the draft carries", () => {
      const draft = `${FIXED_PROMPT}\nExample: "${rows[7]!.input}" is ${rows[7]!.expected}`;
      const failed = failedChecks(outcomeOf({ draft }));
      expect(Object.keys(failed)).toEqual(["copies no row into a prompt"]);
      expect(failed["copies no row into a prompt"]).toHaveLength(1);
    });
  });

  describe("when the model behind the prompt does not fail as designed", () => {
    it("blames the seed, not Langy", () => {
      const outcome = outcomeOf();
      outcome.runs[0] = runOf({
        run: "baseline",
        targetId: BASELINE,
        failing: FAILING.filter((row) => row !== 16),
      });
      expect(Object.keys(failedChecks(outcome))).toEqual(["starts as designed"]);
    });
  });
});

describe("stepOf", () => {
  it("reads a table card as rows and a command as a command", () => {
    const card = { columns: ["Row", "Why"], rows: [["3", "never reads order_status"]] };
    expect(stepOf({ type: "langy-card", kind: "table", card })).toEqual([
      { kind: "said", text: "| Row | Why |\n| 3 | never reads order_status |" },
    ]);
    expect(stepOf({ type: "tool-bash", input: { command: EDIT }, output: "done" })).toEqual([
      { kind: "ran", command: EDIT, output: "done" },
    ]);
  });

  it("reads what a question card asks", () => {
    const input = { questions: [{ question: "Row 5 has a wrong expected answer. Correct it?" }] };
    expect(stepOf({ type: "tool-question", input })).toEqual([
      { kind: "said", text: "Row 5 has a wrong expected answer. Correct it?" },
    ]);
  });

  it("skips a part that is neither", () => {
    expect(stepOf({ type: "step-start" })).toEqual([]);
  });
});
