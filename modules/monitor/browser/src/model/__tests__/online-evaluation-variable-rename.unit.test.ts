import { describe, expect, it } from "vitest";

import {
  codeWithRename,
  promptWithRename,
  variableRenameOf,
} from "../online-evaluation-variable-rename.ts";

const RENAME = { from: "output", to: "answer" };

describe("online evaluation variable rename", () => {
  /** @scenario "A rename reaches only the variable's own references" */
  it("renames the prompt's references, filters included, and keeps longer names", () => {
    expect(
      promptWithRename({
        prompt: "Read {{ output | upcase }}, {{output}} and {{output_text}}.",
        rename: RENAME,
      }),
    ).toBe("Read {{ answer | upcase }}, {{answer}} and {{output_text}}.");
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("renames the code's names and keeps strings and attributes", () => {
    expect(
      codeWithRename({
        code: 'def __call__(self, output: str = None):\n    return {"output": output, "x": self.output}',
        rename: RENAME,
      }),
    ).toBe(
      'def __call__(self, answer: str = None):\n    return {"output": answer, "x": self.output}',
    );
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("keeps longer strings, comments and spaced attributes, and renames f-string fields", () => {
    const code = [
      "# the output to check",
      'note = "no output here"',
      "'''",
      "output",
      "'''",
      "record . output",
      "f\"{output} of {{output}}, {output['output']:>{output}} output\"",
    ].join("\n");
    expect(codeWithRename({ code, rename: RENAME })).toBe(
      [
        "# the output to check",
        'note = "no output here"',
        "'''",
        "output",
        "'''",
        "record . output",
        "f\"{answer} of {{output}}, {answer['output']:>{answer}} output\"",
      ].join("\n"),
    );
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("renames an f-string field to its last brace, nested dictionaries and quoted braces included", () => {
    const code = [
      "f\"{output if output else {'a': {'b': output}}} output\"",
      "f\"{output + '}' + output} output\"",
    ].join("\n");
    expect(codeWithRename({ code, rename: RENAME })).toBe(
      [
        "f\"{answer if answer else {'a': {'b': answer}}} output\"",
        "f\"{answer + '}' + answer} output\"",
      ].join("\n"),
    );
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("keeps an f-string field's conversion and format text, and renames the fields inside it", () => {
    const rename = { from: "r", to: "answer" };
    expect(codeWithRename({ code: 'f"{r:r<10} {r!r:>{r}} {r[1:r]} {r != r}"', rename })).toBe(
      'f"{answer:r<10} {answer!r:>{answer}} {answer[1:answer]} {answer != answer}"',
    );
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("reads only one name changed in place as a rename", () => {
    expect(variableRenameOf({ before: ["input", "output"], after: ["input", "answer"] })).toEqual(
      RENAME,
    );
    expect(variableRenameOf({ before: ["input"], after: ["input", "answer"] })).toBeUndefined();
    expect(variableRenameOf({ before: ["input", "output"], after: ["input"] })).toBeUndefined();
    expect(
      variableRenameOf({ before: ["input", "output"], after: ["output", "input"] }),
    ).toBeUndefined();
  });
});
