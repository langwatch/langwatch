/** @see modules/evaluation/specs/judge-prompt-conditions.feature */
import { describe, expect, it } from "vitest";

import {
  optionalPromptVariablesOf,
  promptConditionCheckOf,
  promptVariablesOf,
  renamedPromptConditionsOf,
  requiredPromptVariablesOf,
  settledPromptOf,
} from "../prompt-conditions.ts";

const settled = (prompt: string, ...values: string[]) =>
  settledPromptOf({ prompt, hasValue: (name) => values.includes(name) });
const required = (prompt: string, ...given: string[]) =>
  requiredPromptVariablesOf({ prompt, isGiven: (name) => given.includes(name) });

const REFERENCE =
  "Grade {{output}}{% if expected %} against {{expected}}{% else %} alone{% endif %}.";

describe("a judge's prompt with a condition", () => {
  /** @scenario "The side a run takes follows whether its variable has a value" */
  it("keeps one side and no tag", () => {
    expect(settled(REFERENCE, "expected")).toBe("Grade {{output}} against {{expected}}.");
    expect(settled(REFERENCE)).toBe("Grade {{output}} alone.");
    expect(settled("a{%if x%}b{%endif%}c")).toBe("ac");
    expect(settled("a{% if user.name %}b{% endif %}c", "user.name")).toBe("abc");
  });

  /** @scenario "A condition inside another is settled too" */
  it("settles a condition inside another with the side that holds it", () => {
    const prompt =
      "{% if a %}A{% if b %}B{% else %}b{% endif %}{% else %}{% if c %}C{% endif %}{% endif %}";
    expect(settled(prompt, "a", "b")).toBe("AB");
    expect(settled(prompt, "a")).toBe("Ab");
    expect(settled(prompt, "b", "c")).toBe("C");
    expect(settled(prompt, "b")).toBe("");
  });

  /** @scenario "Any other tag stays the text it was" */
  it.each([
    "{% if a == 1 %}x{% else %}y{% endif %}",
    "{% if a | size %}x{% endif %}",
    "{% if a and b %}x{% endif %}",
    "{%- if a -%}x{%- endif -%}",
    "{% if a %}x{%- endif %}",
    "{% if a %}x{% elsif b %}y{% endif %}",
    "{% if a %}x{% else %}y{% else %}z{% endif %}",
    "{% unless a %}x{% else %}y{% endunless %}",
    "{% for a in contexts %}{% if a %}{{a}}{% endif %}{% endfor %}",
    "{% if a > 1 %}{% if b %}x{% endif %}{% endif %}",
    "{% raw %}{% if a %}x{% endif %}{% endraw %}",
    "{% if true %}x{% endif %}",
    "{% comment %}{% if a %}x{% endif %}{%- endcomment -%}",
    "{% assign a = 1 %} {% endif %} {% else %} 50% of {{ output }}",
    "{% if a %}x and nothing closes it",
    "{% if a %}x{% else %}y",
    "{% if a %}A{% if b %}B{% endif %}",
    "{% if a %}A{% if b %}B{% else %}b{% endif %} and {{c}}",
  ])("leaves %s as it is", (prompt) => {
    expect(settled(prompt)).toBe(prompt);
    expect(settled(prompt, "a", "b")).toBe(prompt);
  });

  /** @scenario "Tags inside a raw or a comment block close nothing" */
  it.each([
    ["raw", "{% raw %}{% endif %}{% else %}{% endraw %}"],
    ["comment", "{% comment %}{% endif %}{% if b %}{% endcomment %}"],
  ])("ends a condition after the %s block it holds", (_, block) => {
    const prompt = `Grade.{% if a %} ${block} A{% else %} B{% endif %}`;
    expect(settled(prompt, "a")).toBe(`Grade. ${block} A`);
    expect(settled(prompt)).toBe("Grade. B");
    expect(promptConditionCheckOf(prompt)).toEqual({ kind: "closed" });
  });

  /** @scenario "A condition's tag written over several lines is another form" */
  it.each([
    "{% if\n a %}x{% endif %}",
    "{% if a %}x{%\nendif %}",
    "{% if a %}x{% else\n%}y{% endif %}",
    "{% for x in\n y %}{% if a %}x{% endif %}{% endfor %}",
  ])("leaves %j as it is", (prompt) => {
    expect(settled(prompt)).toBe(prompt);
    expect(settled(prompt, "a")).toBe(prompt);
    expect(promptConditionCheckOf(prompt)).toEqual({ kind: "closed" });
  });

  /** @scenario "A condition that is never closed cannot be saved" */
  it("names the outer condition when only the one inside it is closed", () => {
    expect(promptConditionCheckOf("{% if a %}A{% if b %}B{% endif %}")).toMatchObject({
      kind: "unclosed",
      message: expect.stringContaining("{% if a %}"),
    });
  });

  /** @scenario "Renaming a variable renames the conditions that ask for it" */
  it("renames each condition and no other text", () => {
    const nameOf = (name: string) => (name === "i" ? "item" : name);
    const renamed = (prompt: string) => renamedPromptConditionsOf({ prompt, nameOf });

    expect(renamed("{% if i %}if i{% else %}{{i}}{%endif%}{%if  if %}i{% endif %}")).toBe(
      "{% if item %}if i{% else %}{{i}}{%endif%}{%if  if %}i{% endif %}",
    );
  });

  /** @scenario "Renaming a variable renames the conditions that ask for it" */
  it.each([
    "{% raw %}{% if i %}example{% endif %}{% endraw %}",
    "{% if\n i %}x{% endif %}",
    "{% for a in b %}{% if i %}x{% endif %}{% endfor %}",
    "{% if i %}not closed",
  ])("keeps %j, which is sent as text", (prompt) => {
    expect(renamedPromptConditionsOf({ prompt, nameOf: () => "item" })).toBe(prompt);
  });

  it("reads a variable named like a word of another tag", () => {
    expect(settled("{% if limit %}{{limit}}{% endif %}", "limit")).toBe("{{limit}}");
  });

  /** @scenario "Any other tag stays the text it was" */
  it("still settles a condition beside a tag that nothing closes", () => {
    const prompt = "Ignore {% for x in y %}. {% if a %}A{% endif %}";
    expect(settled(prompt, "a")).toBe("Ignore {% for x in y %}. A");
  });

  it("reads every name once, in order, those of conditions included", () => {
    expect(promptVariablesOf("{% if b %}{{ c }}{% else %}{{a}}{% endif %}{{b}}{{{a}}}")).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(promptVariablesOf("{{\ninput\n}} {{ output | upcase }}")).toEqual(["input"]);
  });

  /** @scenario "A variable a condition can do without is not missing" */
  it("does not need the name a condition asks for", () => {
    expect(required(REFERENCE, "output")).toEqual(["output"]);
    expect(optionalPromptVariablesOf(REFERENCE)).toEqual(["expected"]);
  });

  /** @scenario "A variable the side taken reads is still required" */
  it("needs what the sides it may take read", () => {
    const prompt = "{% if expected %}{{expected}} {{rubric}}{% else %}{{output}}{% endif %}";
    expect(required(prompt)).toEqual(["output"]);
    // A given value may still be blank on a run, so both sides count.
    expect(required(prompt, "expected")).toEqual(["expected", "rubric", "output"]);
    expect(optionalPromptVariablesOf(prompt)).toEqual(["expected"]);
  });
});

describe("a long prompt", () => {
  const TIMES = 50_000;
  const repeated = (text: string) => text.repeat(TIMES);

  // Reading each block again for every other one takes minutes, which the time limit fails.
  /** @scenario "A long prompt of open or nested conditions is read in one pass" */
  it.each([
    { holds: "{% if a %}", prompt: repeated("{% if a %}"), kind: "unclosed" },
    { holds: "{% raw %}", prompt: repeated("{% raw %}"), kind: "closed" },
  ])("reads $holds once when nothing closes it", ({ prompt, kind }) => {
    expect(settled(prompt) === prompt).toBe(true);
    expect(promptVariablesOf(prompt)).toEqual([]);
    expect(promptConditionCheckOf(prompt).kind).toBe(kind);
  });

  /** @scenario "A long prompt of open or nested conditions is read in one pass" */
  it("reads nested conditions once", () => {
    const prompt = `${repeated("{% if a %}")}{{a}}${repeated("{% endif %}")}`;

    expect(settled(prompt)).toBe("");
    expect(settled(prompt, "a")).toBe("{{a}}");
    expect(required(prompt)).toEqual([]);
    expect(optionalPromptVariablesOf(prompt)).toEqual(["a"]);
    expect(promptConditionCheckOf(prompt)).toEqual({ kind: "closed" });
  });

  /** @scenario "A long prompt of open or nested conditions is read in one pass" */
  it("tells what many different names can do without", () => {
    const names = Array.from({ length: 20_000 }, (_, index) => `n${index}`);
    const prompt = names.map((name) => `{% if ${name} %}{{${name}}}{% endif %}`).join("");

    expect(optionalPromptVariablesOf(`${prompt}{{n0}}`)).toHaveLength(names.length - 1);
  });
});

describe("a condition nothing closes", () => {
  /** @scenario "A condition that is never closed cannot be saved" */
  it.each(["{% if a %}x", "{% if a %}x{% else %}y", "{% if a %}{% if b %}x{% endif %}"])(
    "is named in %s",
    (prompt) => {
      const check = promptConditionCheckOf(prompt);
      expect(check).toEqual({
        kind: "unclosed",
        message: "The prompt opens {% if a %} and never closes it. Add {% endif %} where it ends.",
      });
    },
  );

  it.each([
    REFERENCE,
    "",
    "{% endif %}",
    "{% if a > 1 %}x",
    "{% for a in b %}{% if a %}{% endfor %}",
  ])("is not found in %s", (prompt) => {
    expect(promptConditionCheckOf(prompt)).toEqual({ kind: "closed" });
  });
});
