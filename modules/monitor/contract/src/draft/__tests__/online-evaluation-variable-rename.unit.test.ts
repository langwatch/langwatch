import { describe, expect, it } from "vitest";

import { promptWithRename, detectVariableRename } from "../online-evaluation-variable-rename.ts";

const RENAME = { from: "output", to: "answer" };
const INPUT = { name: "input", expression: "CapturedInput" };
const OUTPUT = { name: "output", expression: "CapturedOutput" };
const ANSWER = { ...OUTPUT, name: "answer" };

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

  /** @scenario "Renaming a variable renames the conditions that ask for it" */
  it("renames the conditions that ask for it, and no longer name", () => {
    expect(
      promptWithRename({
        prompt: "{% if output %}{{output}}{% endif %}{% if output_text %}x{% endif %}",
        rename: RENAME,
      }),
    ).toBe("{% if answer %}{{answer}}{% endif %}{% if output_text %}x{% endif %}");
  });

  /** @scenario "Renaming a variable renames the conditions that ask for it" */
  it("keeps a condition the judge is sent as text", () => {
    const prompt = "{% raw %}{% if output %}example{% endif %}{% endraw %}";
    expect(promptWithRename({ prompt, rename: RENAME })).toBe(prompt);
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it("reads one name changed in place as a rename", () => {
    expect(detectVariableRename({ before: [INPUT, OUTPUT], after: [INPUT, ANSWER] })).toEqual(
      RENAME,
    );
  });

  /** @scenario "A rename reaches only the variable's own references" */
  it.each([
    { change: "added", before: [INPUT], after: [INPUT, ANSWER] },
    { change: "removed", before: [INPUT, OUTPUT], after: [INPUT] },
    { change: "reordered", before: [INPUT, OUTPUT], after: [OUTPUT, INPUT] },
  ])("does not read an $change variable as a rename", ({ before, after }) => {
    expect(detectVariableRename({ before, after })).toBeUndefined();
  });

  /** @scenario "A word Liquid keeps for itself is not carried into the prompt" */
  it.each(["empty", "blank", "nil", "null", "true", "false"])(
    "does not carry a rename to %s, which no condition can ask for",
    (name) => {
      const after = [INPUT, { ...OUTPUT, name }];
      expect(detectVariableRename({ before: [INPUT, OUTPUT], after })).toBeUndefined();
    },
  );

  /** @scenario "A variable replaced by one that reads something else is not a rename" */
  it("does not read a variable that reads something else as a rename", () => {
    const model = { name: "model", expression: "Models" };
    expect(
      detectVariableRename({ before: [INPUT, OUTPUT], after: [INPUT, model] }),
    ).toBeUndefined();
  });
});
