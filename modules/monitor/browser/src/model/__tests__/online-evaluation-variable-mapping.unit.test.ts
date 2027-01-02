import { DEFAULT_QUERY_PARTS } from "@langwatch/monitor-contract/draft";
/**
 * The Variables rows on the shared mapping picker: mappings, expressions and renames.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import { describe, expect, it } from "vitest";

import {
  expressionOfMapping,
  partsFromRowNames,
  variableMappingOf,
  variableMappingSourcesOf,
  VARIABLE_SOURCE_ID,
  withMappedVariable,
  withUsualVariables,
} from "../online-evaluation-variable-mapping.ts";

const FIELDS = { spanNames: ["get_order"], metadataKeys: ["customer_tier"] };

describe("a variable's usual field", () => {
  const parts = { conditions: [], variables: [] };

  /** @scenario "A variable's usual field follows the level" */
  it.each([
    { level: "trace" as const, input: "CapturedInput", output: "CapturedOutput" },
    {
      level: "conversation" as const,
      input: "first_user_message(ConversationId)",
      output: "llm_readable_trace(TraceId, 8000)",
    },
  ])("reads the $level's own texts", ({ level, input, output }) => {
    const names = ["input", "question", "answer", "output"];
    expect(withUsualVariables({ parts, names, level })?.variables).toEqual([
      { name: "input", expression: input },
      { name: "question", expression: input },
      { name: "answer", expression: output },
      { name: "output", expression: output },
    ]);
    expect(withUsualVariables({ parts, names: ["input", "policy"], level })).toBeUndefined();
  });
});

describe("the variable mapping", () => {
  /** @scenario "A variable maps to its source, or to the expression it reads" */
  it("maps sources, expressions and renames", () => {
    const sources = variableMappingSourcesOf({ level: "trace" });
    expect(sources[0]?.fields.map((field) => field.name)).toEqual([
      "input",
      "output",
      "trace",
      "tools",
      "trace_name",
    ]);
    const full = variableMappingSourcesOf({
      level: "trace",
      fields: { spanNames: ["get_order"], metadataKeys: ["customer_tier", "bad key"] },
      offersSpanOutputs: true,
    });
    const fieldNames = full[0]?.fields.map((field) => field.name);
    expect(fieldNames?.slice(-2)).toEqual(["metadata", "spans"]);
    const metadata = full[0]?.fields.find((field) => field.name === "metadata");
    expect(metadata?.children?.map((child) => child.name)).toEqual(["customer_tier"]);
    const noSpans = variableMappingSourcesOf({
      level: "trace",
      fields: { spanNames: ["get_order"], metadataKeys: [] },
    });
    expect(noSpans[0]?.fields.map((field) => field.name)).not.toContain("spans");
    expect(
      variableMappingSourcesOf({ level: "conversation", fields: FIELDS })[0]?.fields.map(
        (field) => field.name,
      ),
    ).toEqual([
      "conversation",
      "thread",
      "first_message",
      "last_trace",
      "user_id",
      "customer_id",
      "turns",
    ]);

    const metadataVariable = { name: "tier", expression: "Attributes['metadata.customer_tier']" };
    expect(variableMappingOf({ variable: metadataVariable, level: "trace" })).toEqual({
      type: "source",
      sourceId: VARIABLE_SOURCE_ID,
      path: ["metadata", "customer_tier"],
    });
    expect(
      expressionOfMapping({
        mapping: {
          type: "source",
          sourceId: VARIABLE_SOURCE_ID,
          path: ["metadata", "customer_tier"],
        },
        level: "trace",
      }),
    ).toBe("Attributes['metadata.customer_tier']");
    const wholeSpan = "span_output(TraceId, 'get_order', '$')";
    expect(
      variableMappingOf({ variable: { name: "order", expression: wholeSpan }, level: "trace" }),
    ).toEqual({
      type: "source",
      sourceId: VARIABLE_SOURCE_ID,
      path: ["spans", "get_order", "output"],
    });
    expect(
      expressionOfMapping({
        mapping: {
          type: "source",
          sourceId: VARIABLE_SOURCE_ID,
          path: ["spans", "get_order", "output"],
        },
        level: "trace",
      }),
    ).toBe(wholeSpan);
    expect(
      expressionOfMapping({
        mapping: { type: "source", sourceId: VARIABLE_SOURCE_ID, path: ["metadata"] },
        level: "trace",
      }),
    ).toBeUndefined();
    const added = withMappedVariable({
      parts: DEFAULT_QUERY_PARTS,
      mapping: {
        type: "source",
        sourceId: VARIABLE_SOURCE_ID,
        path: ["spans", "Get Order", "output"],
      },
      level: "trace",
    });
    expect(added.variables.at(-1)).toEqual({
      name: "get_order",
      expression: "span_output(TraceId, 'Get Order', '$')",
    });
    const spacedSpan = "span_output(TraceId, 'Get  Order', '$')";
    expect(
      variableMappingOf({
        variable: { name: "order", expression: ` ${spacedSpan} ` },
        level: "trace",
      }),
    ).toEqual({
      type: "source",
      sourceId: VARIABLE_SOURCE_ID,
      path: ["spans", "Get  Order", "output"],
    });
    const upstreamPick = withMappedVariable({
      parts: DEFAULT_QUERY_PARTS,
      mapping: {
        type: "source",
        sourceId: VARIABLE_SOURCE_ID,
        path: ["metadata", "upstream_result"],
      },
      level: "trace",
      reserved: ["upstream_result", "upstream_details"],
    });
    expect(upstreamPick.variables.at(-1)?.name).toBe("upstream_result_2");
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
    const quotedName = {
      ...parts,
      conditions: [{ text: `"input" != ''`, kind: "custom" as const }],
    };
    expect(partsFromRowNames({ parts: quotedName, names: ["question", "output"] }).problem).toBe(
      "A condition reads input, so change that condition before renaming it.",
    );
    const literal = {
      ...parts,
      conditions: [{ text: "Status = 'input'", kind: "custom" as const }],
    };
    expect(partsFromRowNames({ parts: literal, names: ["question", "output"] }).problem).toBe(
      undefined,
    );
  });
});
