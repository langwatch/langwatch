/**
 * What one evaluator version changed against the one before it.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorVersionChanges } from "../online-evaluation-version-diff.ts";

const judge = (settings: Record<string, unknown>, failOn = ["false"]) => ({
  id: "version",
  type: "evaluator",
  config: { evaluatorType: "langevals/llm_boolean", settings },
  engine: { kind: "llm_judge", resultType: "pass_fail", failOn },
});

describe("given two versions of an LLM judge", () => {
  it("reads a changed prompt as text and a changed model as a value", () => {
    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: judge({ model: "openai/gpt-5-mini", prompt: "Is {{output}} polite?" }),
      after: judge({ model: "openai/gpt-5", prompt: "Is {{output}} polite and short?" }),
    });
    expect(changes).toEqual([
      {
        key: "model",
        label: "Model",
        status: "changed",
        kind: "value",
        before: "openai/gpt-5-mini",
        after: "openai/gpt-5",
      },
      {
        key: "prompt",
        label: "Prompt",
        status: "changed",
        kind: "text",
        before: "Is {{output}} polite?",
        after: "Is {{output}} polite and short?",
      },
    ]);
  });

  /** @scenario "A version that only moves a message to another role shows in the prompt's changes" */
  /** @scenario "Compare names a LangWatch model as the picker does" */
  it("names LangWatch's models by the one that answered under each id", () => {
    const changes = evaluatorVersionChanges({
      isJudgeRouted: true,
      before: judge({ model: "langwatch/instant-evals", prompt: "Same" }),
      after: judge({ model: "langwatch/instant-preview", prompt: "Same" }),
    });
    expect(changes).toMatchObject([
      {
        key: "model",
        before: "LangWatch Evals (preview)",
        after: "LangWatch Instant (preview)",
      },
    ]);
  });

  it("reads a message moved to another role as a changed prompt, beside a changed model", () => {
    const versionOf = ({ model, role }: { model: string; role: string }) =>
      judge({ model, prompt: "Be fair.", messages: [{ role, content: "Is {{output}} polite?" }] });
    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: versionOf({ model: "openai/gpt-5-mini", role: "user" }),
      after: versionOf({ model: "openai/gpt-5", role: "assistant" }),
    });
    expect(changes.map((change) => change.key)).toEqual(["model", "prompt"]);
    expect(changes[1]).toMatchObject({
      before: "User:\nIs {{output}} polite?",
      after: "Assistant:\nIs {{output}} polite?",
    });
  });

  /** @scenario "A judge saved without a model stays on the project's default model" */
  it("names the project's default model for a version without a model", () => {
    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: judge({ prompt: "Same" }),
      after: judge({ model: "openai/gpt-5", prompt: "Same" }),
    });
    expect(changes).toMatchObject([
      { key: "model", before: "The project's default model", after: "openai/gpt-5" },
    ]);
  });

  it("finds nothing when a version repeats the one before it", () => {
    const version = judge({ model: "openai/gpt-5", prompt: "Same" });
    expect(
      evaluatorVersionChanges({ isJudgeRouted: false, before: version, after: version }),
    ).toEqual([]);
  });

  it("reads a change of engine to code as the code added", () => {
    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: judge({ model: "openai/gpt-5", prompt: "Same" }),
      after: { id: "v2", type: "code", config: { code: "class Code: pass" } },
    });
    expect(changes.find((change) => change.key === "code")).toMatchObject({
      status: "added",
      after: "class Code: pass",
    });
    expect(changes.find((change) => change.key === "engine")).toMatchObject({
      before: "LLM judge",
      after: "Code",
    });
  });
});

describe("given two versions of a deterministic judge", () => {
  const deterministic = (settings: Record<string, unknown>) => ({
    id: "version",
    type: "evaluator",
    config: { evaluatorType: "langwatch/query", settings },
  });

  /** @scenario "Compare shows what a deterministic version changed" */
  it("reads a changed column and a flipped fail as their own rows", () => {
    expect(
      evaluatorVersionChanges({
        isJudgeRouted: false,
        before: deterministic({ resultType: "matched", column: "matched", failOnMatch: true }),
        after: deterministic({ resultType: "matched", column: "spike", failOnMatch: true }),
      }),
    ).toEqual([
      {
        key: "column",
        label: "Column",
        status: "changed",
        kind: "value",
        before: "matched",
        after: "spike",
      },
    ]);
    expect(
      evaluatorVersionChanges({
        isJudgeRouted: false,
        before: deterministic({ resultType: "matched", column: "matched", failOnMatch: true }),
        after: deterministic({ resultType: "matched", column: "matched", failOnMatch: false }),
      }),
    ).toEqual([
      {
        key: "failOn",
        label: "Counts as a fail",
        status: "changed",
        kind: "value",
        before: "Matched",
        after: "No match",
      },
    ]);
  });

  /** @scenario "Compare shows what a deterministic version changed" */
  it("reads a move from an LLM judge as the engine becoming Query result", () => {
    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: judge({ model: "openai/gpt-5", prompt: "Same" }),
      after: deterministic({ resultType: "matched", column: "matched", failOnMatch: true }),
    });
    expect(changes.find((change) => change.key === "engine")).toMatchObject({
      before: "LLM judge",
      after: "Query result",
    });
    expect(changes.find((change) => change.key === "column")).toMatchObject({
      status: "added",
      after: "matched",
    });
  });
});

describe("given two versions of an exact check", () => {
  const check = (evaluatorType: string, settings: Record<string, unknown>) => ({
    id: "version",
    type: "evaluator",
    config: { evaluatorType, settings },
  });

  /** @scenario "Compare shows what changed in an exact check" */
  it("shows the switch that changed in an exact match", () => {
    const match = (case_sensitive: boolean) => check("langevals/exact_match", { case_sensitive });
    expect(
      evaluatorVersionChanges({ isJudgeRouted: false, before: match(false), after: match(true) }),
    ).toEqual([
      {
        key: "ignoresCase",
        label: "Ignore upper and lower case",
        status: "changed",
        kind: "value",
        before: "On",
        after: "Off",
      },
    ]);
  });

  /** @scenario "Compare shows what changed in an exact check" */
  it("shows the rules before and after", () => {
    const rules = (value: string) =>
      check("langevals/basic", { rules: [{ field: "output", rule: "contains", value }] });
    expect(
      evaluatorVersionChanges({
        isJudgeRouted: false,
        before: rules("refund"),
        after: rules("return"),
      }),
    ).toEqual([
      {
        key: "rules",
        label: "Pass when",
        status: "changed",
        kind: "text",
        before: 'Output contains "refund"',
        after: 'Output contains "return"',
      },
    ]);
  });
});

describe("given two versions of a judge the editor cannot read", () => {
  /** @scenario "Compare shows the stored settings of a judge the editor cannot read" */
  it("compares their stored settings instead of finding nothing", () => {
    const described = (prompt: string) => ({
      id: "version",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "langwatch/instant-evals", prompt },
      },
      engine: {
        kind: "decision",
        resultType: "pass_fail",
        reasons: { options: [{ name: "rude", description: "Talks down" }], askWhen: "fail" },
      },
    });
    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: described("Is {{output}} polite?"),
      after: described("Is {{output}} polite and short?"),
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ key: "settings", label: "Settings", kind: "text" });
    expect(changes[0]?.before).toContain("Is {{output}} polite?");
    expect(changes[0]?.after).toContain("Is {{output}} polite and short?");
  });
});

describe("given two versions of a PII judge that differ only in a kept setting", () => {
  /** @scenario "Compare shows a change in a setting the editor keeps but does not show" */
  it("compares their stored settings instead of finding nothing", () => {
    const pii = (language: string) => ({
      id: "version",
      type: "evaluator",
      config: {
        evaluatorType: "presidio/pii_detection",
        settings: { entities: { person: true }, min_threshold: 0.5, language },
      },
      engine: { kind: "specialised", evaluatorType: "presidio/pii_detection" },
    });

    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: pii("en"),
      after: pii("nl"),
    });

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ key: "piiKept", label: "Other settings", kind: "text" });
    expect(changes[0]?.before).toContain('"language": "en"');
    expect(changes[0]?.after).toContain('"language": "nl"');
  });

  /** @scenario "Compare shows a change in a setting the editor keeps but does not show" */
  it("shows the kept setting beside a confidence that changed with it", () => {
    const pii = (language: string, min_threshold: number) => ({
      id: "version",
      type: "evaluator",
      config: {
        evaluatorType: "presidio/pii_detection",
        settings: { entities: { person: true }, min_threshold, language },
      },
      engine: { kind: "specialised", evaluatorType: "presidio/pii_detection" },
    });

    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: pii("en", 0.5),
      after: pii("nl", 0.7),
    });

    expect(changes.map((change) => change.key)).toEqual(["piiConfidence", "piiKept"]);
  });
});

describe("given two versions of a judge that learn from other examples", () => {
  /** @scenario "Compare shows the examples a version added and removed" */
  it("shows the one added and the one removed, each with its answer and note", () => {
    const holding = (annotationId: string, output: string, note: string) => {
      const version = judge({ model: "openai/gpt-5", prompt: "Same" });
      const example = { annotationId, variables: { output }, expected: { passed: false }, note };
      return { ...version, engine: { ...version.engine, examples: [example] } };
    };

    const changes = evaluatorVersionChanges({
      isJudgeRouted: false,
      before: holding("annotation_1", "Sure, whatever.", ""),
      after: holding("annotation_2", "x".repeat(400), "Says nothing."),
    });

    expect(changes).toEqual([
      expect.objectContaining({
        label: "Example",
        status: "added",
        after: `${"x".repeat(300)}...\nShould be Fail. Says nothing.`,
      }),
      expect.objectContaining({
        label: "Example",
        status: "removed",
        before: "Sure, whatever.\nShould be Fail",
      }),
    ]);
  });
});
