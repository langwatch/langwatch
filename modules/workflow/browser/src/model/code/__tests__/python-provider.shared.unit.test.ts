import { describe, expect, it } from "vitest";

import {
  defaultValueLiteralFor,
  findLastReturnDict,
  literalKindFor,
  literalKindOf,
  missingOutputsOf,
  parseSimpleDictEntries,
  scanImports,
} from "../python-provider.shared.ts";

describe("Workflow Python provider helpers", () => {
  it("classifies declared fields and literal values", () => {
    expect(literalKindFor("json_schema")).toBe("dict");
    expect(literalKindOf("['one']")).toBe("list");
    expect(defaultValueLiteralFor("bool")).toBe("False");
  });

  it("uses the last return dictionary for output validation", () => {
    const source = "return {'old': 1}\nreturn {'answer': 'new'}";

    expect(findLastReturnDict(source)).toEqual({
      body: "'answer': 'new'",
      bodyStart: 26,
    });
  });

  /** @scenario "An output the code may leave out is not warned on" */
  it("misses an output the source never names, unless it is optional", () => {
    const source = "return {\"passed\": True, 'details': ''}";
    const named = [
      { identifier: "passed", type: "bool" },
      { identifier: "details", type: "str" },
    ];
    const score = { identifier: "score", type: "float" };
    const optional = { ...score, isOptional: true };

    expect(missingOutputsOf({ source, outputs: [...named, optional] })).toEqual([]);
    expect(missingOutputsOf({ source, outputs: [...named, score] })).toEqual([score]);
  });

  it("parses top-level dictionary entries without splitting nested values", () => {
    expect(parseSimpleDictEntries("'answer': {'nested': 1}, 'count': 2")).toEqual([
      { key: "answer", value: "{'nested': 1}", valueOffset: 10 },
      { key: "count", value: "2", valueOffset: 34 },
    ]);
  });

  it("recognises supported Python imports for member completion", () => {
    expect([...scanImports("import math")].map(([name]) => name)).toEqual(["math"]);
  });
});
