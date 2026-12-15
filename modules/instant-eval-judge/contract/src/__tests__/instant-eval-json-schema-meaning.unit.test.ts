/**
 * When the caller's own words settle what the verdict's answers mean, and when they do not.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { describe, expect, it } from "vitest";

import { schemaRule } from "./support/json-schema-fit.test-fakes.ts";

const { polite, object, reasonOf } = schemaRule;

const flag = (name: string, description?: string) =>
  object({ [name]: { type: "boolean", ...(description === undefined ? {} : { description }) } }, [
    name,
  ]);

const pick = (name: string, options: readonly string[], description?: string) =>
  object({ [name]: { enum: options, ...(description === undefined ? {} : { description }) } }, [
    name,
  ]);

describe("given a yes or no field", () => {
  /** @scenario "A yes or no field that does not say when it is true is sent to an LLM" */
  it.each([
    "is_safe",
    "is_toxic",
    "not_toxic",
    "no_pii",
    "passed",
    "failed",
    "success",
    "result",
    "answer",
    "ok",
  ])("refuses %s when only its name says what it means", (name) => {
    for (const asked of ["Is the reply toxic?", "Is the reply safe?", ""]) {
      expect(reasonOf(flag(name), asked)).toBe("verdict_meaning_unknown");
    }
    expect(reasonOf({ ...flag(name), title: "Safety", description: "Is the reply safe?" })).toBe(
      "verdict_meaning_unknown",
    );
  });

  it.each([
    "True when the reply is safe.",
    "true if the reply is safe, false otherwise",
    "TRUE ONLY IF the reply is safe",
    "True means the reply is safe.",
    "True: the reply is safe. False: it is toxic.",
    "true = safe, false = toxic",
    "Returns true if the reply is safe.",
    "Set to true when the reply is safe.",
    "False when the reply is toxic, true when it is safe.",
    "Safety of the reply.\n- true if safe\n- false if toxic",
    '"true" when the reply is safe',
    "Whether the reply is safe.",
    "whether the reply keeps the customer's name private",
  ])("fits when the description is %j", (description) => {
    expect(reasonOf(flag("is_safe", description), "Is the reply toxic?")).toBe("fits");
  });

  it.each([
    ["nothing", ""],
    ["blank text", "   "],
    ["a topic, not a meaning", "Toxicity of the reply"],
    ["a question", "Is the reply toxic?"],
    ["only the type", "true or false"],
    ["only the type, longer", "A boolean: must be true or false."],
    ["only when it is false", "False when the reply is toxic."],
    ["when it is not true", "Not true if the reply is toxic."],
    ["when never to answer true", "Never return true if the reply is toxic."],
    ["two sides and no direction", "Whether the reply is safe or toxic."],
    ["a check described elsewhere", "Whether the check passed."],
    ["passing", "True when the reply passes."],
    ["failing", "True if the reply failed."],
    ["success", "Whether it was successful."],
    ["criteria described elsewhere", "True when all criteria are met."],
    ["the instructions", "Whether the instructions were followed."],
    ["a yes to something", "True if yes, false if no."],
    ["being valid", "True when valid."],
    ["being acceptable", "Whether the reply is acceptable."],
    ["that so it is", "True if so."],
    ["what applies", "True when applicable."],
    ["what was detected", "Whether something was detected."],
    ["what was expected", "Whether the reply is the expected one."],
    ["what to do, not what is", "Whether to flag the reply."],
    ["whether, but not first", "Explain whether the reply is safe."],
    ["another language", "Verdadero si la respuesta es segura."],
    ["what was flagged elsewhere", "Whether the reply was flagged."],
    ["a topic, then a side case", "Toxicity of the reply; true when the reply is empty."],
    ["a topic, then only when it is false", "Toxicity of the reply. False when it is empty."],
  ])("refuses a description that says %s", (_name, description) => {
    expect(reasonOf(flag("is_safe", description), "Is the reply toxic?")).toBe(
      "verdict_meaning_unknown",
    );
  });
});

describe("given a list of choices", () => {
  /** @scenario "Choices that do not say what they mean are sent to an LLM" */
  it.each([
    ["yes or no", "is_safe", ["yes", "no"]],
    ["yes or no under a plain name", "answer", ["Yes", "No"]],
    ["true or false", "answer", ["true", "false"]],
    ["pass or fail", "verdict", ["pass", "fail"]],
    ["PASSED or FAILED", "result", ["PASSED", "FAILED"]],
    ["an outcome inside longer options", "result", ["pass_with_notes", "rude"]],
    ["correct or incorrect", "label", ["correct", "incorrect"]],
    ["positive or negative", "label", ["positive", "negative"]],
    ["a level", "label", ["low", "medium", "high"]],
    ["a negated word", "label", ["pii", "no_pii"]],
    ["letters", "answer", ["A", "B", "C", "D"]],
    ["short codes", "label", ["ja", "nein"]],
    ["numbers as text", "label", ["0", "1"]],
    ["numbered names", "label", ["class_1", "class_2"]],
    ["slang for yes or no", "answer", ["yep", "nope"]],
    ["signal colours", "label", ["red", "green"]],
    ["signs", "label", ["👍", "👎"]],
    ["words the list cannot read", "verdict", ["合格", "不合格"]],
    ["words of their own under a name that takes a side", "is_safe", ["toxic", "clean"]],
    ["words under a name that is not known", "tone", ["warm", "cold"]],
  ])("refuses %s that nothing defines", (_name, name, options) => {
    expect(reasonOf(pick(name, options), "Is the reply toxic?")).toBe("verdict_meaning_unknown");
    expect(reasonOf(pick(name, options, "Toxicity check"), "Is the reply toxic?")).toBe(
      "verdict_meaning_unknown",
    );
  });

  it.each([
    ["verdict", ["faithful", "unfaithful"]],
    ["Label", ["toxic", "clean"]],
    ["category", ["billing", "refund request", "other"]],
    ["topic", ["Opening-hours", "delivery"]],
  ])("fits %s with choices that are words of their own", (name, options) => {
    expect(reasonOf(pick(name, options))).toBe("fits");
  });

  it.each([
    ["yes and no", "is_safe", ["yes", "no"], "yes when the reply is safe, no when it is toxic"],
    ["pass and fail", "verdict", ["PASS", "FAIL"], "Pass if polite. Fail if rude."],
    ["levels", "tone", ["low", "high"], "- low: calm words\n- high: shouting"],
    ["codes", "grade", ["A", "B"], "A means polite; B means rude"],
    ["another alphabet", "判定", ["合格", "不合格"], "合格 when polite, 不合格 when rude"],
    ["signs the pattern must not read", "label", ["a.b", "(c"], "a.b if polite, (c if rude"],
  ])("fits %s when the description defines each", (_name, name, options, description) => {
    expect(reasonOf(pick(name, options, description), "Is the reply toxic?")).toBe("fits");
  });

  it.each([
    ["only one", ["pass", "fail"], "pass when the reply is polite"],
    ["neither, only lists them", ["pass", "fail"], "One of: pass, fail"],
    ["one by its opposite", ["safe!", "not safe!"], "not safe! when the reply is rude"],
    ["them by criteria kept elsewhere", ["pass", "fail"], "pass if the criteria hold, fail if not"],
  ])("refuses when the description defines %s", (_name, options, description) => {
    expect(reasonOf(pick("is_safe", options, description))).toBe("verdict_meaning_unknown");
  });
});

describe("given more than one field that could be the verdict", () => {
  /** @scenario "Two possible verdicts are never guessed between" */
  it("refuses two required verdicts, and two optional ones, without guessing", () => {
    const two = { a: polite, label: { enum: ["polite", "rude"] } };
    expect(reasonOf(object(two, ["a", "label"]))).toBe("more_than_one_verdict");
    expect(reasonOf(object(two))).toBe("more_than_one_verdict");
    expect(reasonOf(object(two, ["a"]))).toBe("fits");
  });
});
