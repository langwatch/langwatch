/**
 * @vitest-environment node
 * The program of each exact check against the verdict langevals gave on the same input (ADR-287).
 * test_exact_check_programs.py and test_context_check_programs.py in services/langevals check the
 * recorded verdicts, and run the programs that need a library, beside the real evaluators.
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { isExactCheckType } from "../code-evaluator.ts";
import { exactCheckProgramOf } from "../exact-checks.ts";
import contextPrograms from "./fixtures/context-check-programs.json" with { type: "json" };
import recorded from "./fixtures/exact-check-verdicts.json" with { type: "json" };

/** Runs each program as the sandbox does: `Code()(**inputs)`, its error named by its class. */
const RUNNER = `
import inspect, json, sys

answers = []
for case in json.load(sys.stdin):
    scope = {}
    exec(compile(case["program"], "<program>", "exec"), scope)
    check = scope["Code"]()
    names = inspect.signature(check.__call__).parameters
    try:
        answer = check(**{name: case["data"].get(name, "") for name in names})
        answers.append({"status": "processed", **{k: v for k, v in answer.items() if v is not None}})
    except Exception as error:
        answers.append({"status": "error", "details": str(error)})
print(json.dumps(answers))
`;

function python({ code, stdin }: { code: string; stdin: string }): unknown {
  const { stdout, stderr, status } = spawnSync("python3", ["-c", code], {
    input: stdin,
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(stderr);
  return JSON.parse(stdout);
}

function programOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Record<string, unknown>;
}): string {
  if (!isExactCheckType(evaluatorType)) throw new Error(`${evaluatorType} is not an exact check`);
  const program = exactCheckProgramOf({ evaluatorType, settings });
  if (program.kind !== "code") throw new Error("the settings were refused");
  return program.config.code;
}

type Recorded = Readonly<{
  name: string;
  evaluatorType: string;
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
  /** The program that needs a library, for a case Python alone cannot run. */
  program?: string | undefined;
  langevals: Record<string, unknown>;
}>;
const recordedCases: readonly Recorded[] = recorded;
const cases = recordedCases.map((entry) => ({
  ...entry,
  written: programOf(entry),
}));

describe("given the verdicts recorded from langevals", () => {
  describe("when each program is written from its settings", () => {
    /** @scenario "Each recorded langevals verdict has the program that gave the same one" */
    it("gives the recorded verdict again where Python alone can run it", () => {
      const runnable = cases.filter(({ program }) => program === undefined);

      const answers = python({
        code: RUNNER,
        stdin: JSON.stringify(runnable.map(({ written, data }) => ({ program: written, data }))),
      });

      expect(runnable.length).toBeGreaterThan(80);
      expect(answers).toEqual(runnable.map(({ langevals }) => langevals));
    });

    /** @scenario "Each recorded langevals verdict has the program that gave the same one" */
    it.each(cases.filter(({ program }) => program !== undefined))(
      "writes the recorded program for $name",
      ({ written, program }) => {
        expect(written).toBe(program);
      },
    );

    /** @scenario "Each recorded langevals verdict has the program that gave the same one" */
    it.each(Object.entries(contextPrograms))(
      "writes the recorded program for %s",
      (key, program) => {
        const [evaluatorType = "", distance] = key.split(" ");

        expect(programOf({ evaluatorType, settings: { distance_measure: distance } })).toBe(
          program,
        );
      },
    );
  });
});

describe("given a rule whose value holds quotes, a line break and code", () => {
  describe("when the program is written", () => {
    /** @scenario "A setting with quotes, line breaks or code in it stays text" */
    it("keeps the value one string", () => {
      const value = 'end"\nimport os\nos._exit(3) # \\ ${x} {y} \u2028';
      const rules = [{ field: "output", rule: "contains", value }];

      const read = python({
        code: "import json, sys\nscope = {}\nexec(sys.stdin.read(), scope)\nprint(json.dumps(scope['RULES']))",
        stdin: programOf({ evaluatorType: "langevals/basic", settings: { rules } }),
      });

      expect(read).toEqual(rules);
    });
  });
});

describe("given settings the check does not accept", () => {
  it("refuses them, and reads a setting saved as null as its default", () => {
    expect(
      exactCheckProgramOf({ evaluatorType: "langevals/basic", settings: { rules: "Your" } }),
    ).toEqual({ kind: "refused" });
    expect(programOf({ evaluatorType: "langevals/valid_format", settings: { format: null } })).toBe(
      programOf({ evaluatorType: "langevals/valid_format", settings: {} }),
    );
  });
});
