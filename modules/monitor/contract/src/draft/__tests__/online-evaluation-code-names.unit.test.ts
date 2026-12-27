import { describe, expect, it } from "vitest";

import {
  codeParametersOf,
  codeWithRename,
  isReservedInPython,
  namesInUseOf,
} from "../online-evaluation-code-names.ts";

const RENAME = { from: "output", to: "answer" };

/** A code judge taking input and `variable`, with `lines` as its body. */
function codeOf({ variable, lines }: { variable: string; lines: readonly string[] }): string {
  return [
    "import json",
    "",
    "class Code:",
    `    def __call__(self, input: str = None, ${variable}: str = None):`,
    ...lines.map((line) => `        ${line}`),
    "",
    "def helper(output):",
    "    return output",
  ].join("\n");
}

function renamed(lines: readonly string[], rename = RENAME): string {
  return codeWithRename({ code: codeOf({ variable: rename.from, lines }), rename });
}

describe("a query variable renamed in a code judge", () => {
  /** @scenario "A rename reaches only the variable's own references" */
  it("renames the parameter and its uses, and keeps strings, attributes and other functions", () => {
    expect(renamed(['return {"output": output, "x": self.output}'])).toBe(
      codeOf({ variable: "answer", lines: ['return {"output": answer, "x": self.output}'] }),
    );
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("keeps longer strings, comments and spaced attributes, and renames f-string fields", () => {
    const lines = (name: string) => [
      "# the output to check, isn't it",
      'note = "no output here"',
      "'''",
      "output",
      "'''",
      "record . output",
      `f"{${name}} of {{output}}, {${name}['output']:>{${name}}} output"`,
    ];
    expect(renamed(lines("output"))).toBe(codeOf({ variable: "answer", lines: lines("answer") }));
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("renames an f-string field to its last brace, nested dictionaries and quoted braces included", () => {
    const lines = (name: string) => [
      `f"{${name} if ${name} else {'a': {'b': ${name}}}} output"`,
      `f"{${name} + '}' + ${name}} output"`,
    ];
    expect(renamed(lines("output"))).toBe(codeOf({ variable: "answer", lines: lines("answer") }));
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("keeps an f-string field's conversion and format text, and renames the fields inside it", () => {
    const rename = { from: "r", to: "answer" };
    expect(renamed(['return f"{r:r<10} {r!r:>{r}} {r[1:r]} {r != r}"'], rename)).toBe(
      codeOf({
        variable: "answer",
        lines: [
          'return f"{answer:r<10} {answer!r:>{answer}} {answer[1:answer]} {answer != answer}"',
        ],
      }),
    );
  });

  /** @scenario "A rename keeps the names of the arguments the code passes to other functions" */
  it.each([
    [
      'text = "Said: {output}".format(output=output)',
      'text = "Said: {output}".format(output=answer)',
    ],
    [
      "client.embeddings.create(output = output.strip())",
      "client.embeddings.create(output = answer.strip())",
    ],
    ['f"{judge(output=output)}"', 'f"{judge(output=answer)}"'],
    ["judge(output == output)", "judge(answer == answer)"],
    ["judge(answer=output)", "judge(answer=answer)"],
  ])("renames %j into %j", (before, after) => {
    expect(renamed([before])).toBe(codeOf({ variable: "answer", lines: [after] }));
  });

  /** @scenario "A rename to a name the code already uses leaves the code as it is" */
  it.each([
    "answer = output.strip()",
    "return [answer for answer in output]",
    "return (lambda answer: answer + output)(1)",
    'return f"{answer} {output}"',
  ])("leaves the code alone when it already uses the new name: %s", (line) => {
    expect(renamed([line])).toBe(codeOf({ variable: "output", lines: [line] }));
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("renames in the first class alone when the code has several", () => {
    const helper = "\n\nclass Tone:\n    def __call__(self, output):\n        return output";
    const code = (variable: string) => codeOf({ variable, lines: [`return ${variable}`] }) + helper;
    expect(codeWithRename({ code: code("output"), rename: RENAME })).toBe(code("answer"));
  });

  /** @scenario "A rename to a name the code already uses leaves the code as it is" */
  it("leaves the code alone when another parameter has the new name", () => {
    const code = codeOf({ variable: "output", lines: ["return {}"] });
    expect(codeWithRename({ code, rename: { from: "output", to: "input" } })).toBe(code);
  });

  /** @scenario "A rename the code cannot follow leaves the code as it is" */
  it.each([
    'return locals()["output"]',
    'return eval("output")',
    "return (lambda output: output)(output)",
    'return f"{output=}"',
    "from judge import output",
    'return "unclosed + output',
  ])("leaves the code alone when a use cannot be followed: %s", (line) => {
    expect(renamed([line])).toBe(codeOf({ variable: "output", lines: [line] }));
  });

  /** @scenario "A rename the code cannot follow leaves the code as it is" */
  it("leaves code with no __call__, or without the variable, as it is", () => {
    const code = "def judge(output):\n    return output";
    expect(codeWithRename({ code, rename: RENAME })).toBe(code);
    const other = codeOf({ variable: "question", lines: ["return output"] });
    expect(codeWithRename({ code: other, rename: RENAME })).toBe(other);
  });
});

describe("the variables a code judge takes", () => {
  /** @scenario "The variables are the ones the judge reads" */
  it.each([
    ['output: str = "x" * LIMIT', ["output"]],
    ["output=max(1, LIMIT), policy: dict[str, int] = BASE | {}", ["output", "policy"]],
    ["key=lambda left, right: left * right, *, output", ["key", "output"]],
    ["output, **kwargs", ["output"]],
  ])("reads the parameters of %j and no name in a default", (parameters, taken) => {
    const code = `class Code:\n    def __call__(self, ${parameters}):\n        return output\n`;
    expect(codeParametersOf(code)).toEqual(taken);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it.each([
    [
      "a class inside a function",
      "def build():\n    class Tone:\n        def __call__(self, tone):\n            return tone\n",
    ],
    [
      "a class inside a class",
      "class Rules:\n    class Tone:\n        def __call__(self, tone):\n            return tone\n",
    ],
  ])("reads the class that runs, not %s", (_name, before) => {
    const code = codeOf({ variable: "output", lines: ["return output"] });
    expect(codeParametersOf(before + code)).toEqual(["input", "output"]);
  });
});

describe("the names a code judge uses for something else", () => {
  const inUse = (line: string, variables = ["input", "answer"]) =>
    namesInUseOf({ code: codeOf({ variable: "output", lines: [line] }), variables });

  /** @scenario "Code that already uses a variable's name for something else says so" */
  it.each([
    "answer = output.strip()",
    "answer: str = output",
    "answer, rest = output.split()",
    "answer += output",
    "for index, answer in enumerate(output): print(answer)",
    "if (answer := output): return answer",
    "with open(output) as answer: pass",
    "return answer(output)",
  ])("names answer in %j", (line) => {
    expect(inUse(line)).toEqual(["answer"]);
  });

  /** @scenario "Code that already uses a variable's name for something else says so" */
  it("names a module the code imports and uses", () => {
    expect(inUse("return json.loads(output)", ["json"])).toEqual(["json"]);
  });

  /** @scenario "Code whose parameters differ from the variables is pointed out" */
  it.each(["return output", "return answer == output", "return judge(answer=output)"])(
    "names nothing in %j",
    (line) => {
      expect(inUse(line)).toEqual([]);
    },
  );
});

describe("the names Python keeps", () => {
  /** @scenario "Code refuses a query variable named self" */
  it("refuses self and Python's own words, and takes the rest", () => {
    expect(["self", "class", "from"].every(isReservedInPython)).toBe(true);
    expect(["input", "output", "constructor"].some(isReservedInPython)).toBe(false);
  });
});
