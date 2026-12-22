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
