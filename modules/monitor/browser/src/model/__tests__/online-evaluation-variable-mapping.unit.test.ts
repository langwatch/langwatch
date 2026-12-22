/**
 * The Variables rows on the shared mapping picker: mappings, expressions and renames.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_QUERY_PARTS } from "../online-evaluation-query-words.ts";
import {
  expressionOfMapping,
  partsFromRowNames,
  variableMappingOf,
  variableMappingSourcesOf,
  VARIABLE_SOURCE_ID,
} from "../online-evaluation-variable-mapping.ts";

describe("the variable mapping", () => {
  /** @scenario "A variable maps to its source, or to the expression it reads" */
  it("maps sources, expressions and renames", () => {
    const sources = variableMappingSourcesOf("trace");
    expect(sources[0]?.fields.map((field) => field.name)).toEqual([
      "input",
      "output",
      "trace",
      "tools",
    ]);
    expect(
      variableMappingOf({
        variable: { name: "input", expression: "CapturedInput" },
        level: "trace",
      }),
    ).toEqual({ type: "source", sourceId: VARIABLE_SOURCE_ID, path: ["input"] });
    expect(
      expressionOfMapping({
        mapping: { type: "source", sourceId: VARIABLE_SOURCE_ID, path: ["output"] },
        level: "trace",
      }),
    ).toBe("CapturedOutput");

    const spanOutput = "span_output(TraceId, 'get_order', '$.status')";
    expect(
      variableMappingOf({ variable: { name: "status", expression: spanOutput }, level: "trace" }),
    ).toEqual({ type: "value", value: spanOutput });
    expect(
      expressionOfMapping({ mapping: { type: "value", value: ` ${spanOutput} ` }, level: "trace" }),
    ).toBe(spanOutput);
    expect(expressionOfMapping({ mapping: undefined, level: "trace" })).toBeUndefined();

    const renamed = partsFromRowNames({
      parts: DEFAULT_QUERY_PARTS,
      names: ["question", "output"],
    });
    expect(renamed.problem).toBeUndefined();
    expect(renamed.parts.variables[0]).toEqual({ name: "question", expression: "CapturedInput" });

    expect(
      partsFromRowNames({ parts: DEFAULT_QUERY_PARTS, names: ["output", "output"] }).problem,
    ).toBe("Another variable is already called output.");
    expect(
      partsFromRowNames({
        parts: DEFAULT_QUERY_PARTS,
        names: ["upstream_result", "output"],
        reserved: ["upstream_result"],
      }).problem,
    ).toMatch(/already read from the evaluation this runs after/);
    expect(
      partsFromRowNames({ parts: DEFAULT_QUERY_PARTS, names: ["1st", "output"] }).problem,
    ).toMatch(/starts with a letter or an underscore/);
    expect(
      partsFromRowNames({ parts: DEFAULT_QUERY_PARTS, names: ["output"] }).parts.variables,
    ).toEqual([{ name: "output", expression: "CapturedOutput" }]);
  });

  /** @scenario "A variable a condition reads keeps its name" */
  it("refuses to rename a variable a condition reads by its name", () => {
    const parts = {
      ...DEFAULT_QUERY_PARTS,
      conditions: [{ text: "input != ''", kind: "custom" as const }],
    };
    const refused = partsFromRowNames({ parts, names: ["question", "output"] });
    expect(refused.problem).toBe(
      "A condition reads input, so change that condition before renaming it.",
    );
    expect(refused.parts).toBe(parts);
    const literal = {
      ...parts,
      conditions: [{ text: "Status = 'input'", kind: "custom" as const }],
    };
    expect(partsFromRowNames({ parts: literal, names: ["question", "output"] }).problem).toBe(
      undefined,
    );
  });
});
