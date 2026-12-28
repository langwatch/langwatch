/**
 * @vitest-environment node
 * What a retired check, moved to an LLM judge, reads from its online evaluation's mappings.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { SAME_MEANING_PROMPT } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationExecutionDeps } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationDataService } from "../evaluation-data.service.ts";

const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: { thread_id: "thread-1", expected_output: "It ships tomorrow." },
  timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
  input: { value: "Where is my order?" },
  output: { value: "It leaves in a day." },
  spans: [],
};
const EXPECTED = { source: "metadata", key: "expected_output" };
const CONVERSATION = { type: "thread", source: "traces", selectedFields: ["input", "output"] };

function dataFor({
  mapping,
  prompt,
  trace = TRACE,
}: {
  mapping: Record<string, unknown>;
  prompt: string;
  trace?: Trace;
}) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({
      traces: createApiFixture<EvaluationExecutionDeps["traces"]>({
        readThreadsTraces: async () => [trace],
      }),
    }),
  ).buildDataForEvaluation({
    evaluatorType: "langevals/llm_boolean",
    trace,
    mappings: { mapping, expansions: [] } as never,
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: 8_000,
    prompt,
  });
}

describe("given a word-overlap check the upgrade moved to an LLM judge", () => {
  const mapping = { output: { source: "output" }, expected_output: EXPECTED };

  /** @scenario "A moved online check still reads the fields it was given" */
  it("hands the judge the mapped expected output its question names", async () => {
    const built = await dataFor({ mapping, prompt: SAME_MEANING_PROMPT });

    expect(built.data).toMatchObject({
      output: "It leaves in a day.",
      expected_output: "It ships tomorrow.",
    });
  });

  /** @scenario "A moved online check still reads the fields it was given" */
  it("skips a trace that has no expected output, naming it", async () => {
    const trace = { ...TRACE, metadata: {} };

    await expect(dataFor({ mapping, prompt: SAME_MEANING_PROMPT, trace })).rejects.toMatchObject({
      code: "evaluator_missing_field",
      meta: { field: "expected_output", onTrace: true },
    });
  });

  it("leaves out a mapped field the question does not name, which skips no trace", async () => {
    const trace = { ...TRACE, metadata: {} };

    const built = await dataFor({ mapping, prompt: "Is {{output}} polite?", trace });

    expect(built.data).not.toHaveProperty("expected_output");
  });

  it("judges a trace without a field only a condition of the prompt reads", async () => {
    const trace = { ...TRACE, metadata: {} };
    const prompt = "{% if expected_output %}Compare with {{expected_output}}{% endif %} {{output}}";

    const built = await dataFor({ mapping, prompt, trace });

    expect(built.data).toMatchObject({ output: "It leaves in a day.", expected_output: "" });
  });

  /** @scenario "A trace is skipped only for a field the side it takes reads" */
  it("judges a trace whose fallback is empty when its condition has a value", async () => {
    const prompt =
      "{% if expected_output %}{{expected_output}}{% else %}{{fallback}}{% endif %} {{output}}";
    const withFallback = { ...mapping, fallback: { source: "metadata", key: "fallback" } };
    const trace = { ...TRACE, metadata: {} };

    const built = await dataFor({ mapping: withFallback, prompt });
    expect(built.data).toMatchObject({ expected_output: "It ships tomorrow.", fallback: "" });

    await expect(dataFor({ mapping: withFallback, prompt, trace })).rejects.toMatchObject({
      code: "evaluator_missing_field",
      meta: { field: "fallback", onTrace: true },
    });
  });
});

describe("given an LLM judge whose question names only the conversation", () => {
  /** @scenario "A conversation alone is enough for a check that reads one" */
  it("hands the judge the conversation its mapping reads", async () => {
    const built = await dataFor({
      mapping: { conversation: CONVERSATION },
      prompt: "Read the conversation {{conversation}}.",
    });

    expect(JSON.stringify(built.data.conversation)).toContain("Where is my order?");
  });
});
