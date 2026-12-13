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

  it("finds nothing when a version repeats the one before it", () => {
    const version = judge({ model: "openai/gpt-5", prompt: "Same" });
    expect(evaluatorVersionChanges({ before: version, after: version })).toEqual([]);
  });

  it("reads a change of engine to code as the code added", () => {
    const changes = evaluatorVersionChanges({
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
      before: described("Is {{output}} polite?"),
      after: described("Is {{output}} polite and short?"),
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ key: "settings", label: "Settings", kind: "text" });
    expect(changes[0]?.before).toContain("Is {{output}} polite?");
    expect(changes[0]?.after).toContain("Is {{output}} polite and short?");
  });
});
