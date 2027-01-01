/**
 * @vitest-environment node
 * What a retired check, moved to an LLM judge, reads from its online evaluation's mappings.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { readRetiredEvaluator, SAME_MEANING_PROMPT } from "@langwatch/evaluator-contract";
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

/** The question the upgrade writes for a retired check. */
function movedPromptOf(evaluatorType: string): string {
  const read = readRetiredEvaluator({ evaluatorType, settings: {} });
  if (read.kind === "current") throw new Error(`${evaluatorType} is not retired`);
  return read.judgeOn({ model: "openai/gpt-6-luna", kind: "llm_judge" }).settings.prompt;
}

function dataFor({
  mapping,
  prompt,
  trace = TRACE,
  isEditorOn = true,
}: {
  mapping: Record<string, unknown>;
  prompt: string;
  trace?: Trace;
  isEditorOn?: boolean;
}) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({
      traces: createApiFixture<EvaluationExecutionDeps["traces"]>({
        readThreadsTraces: async () => [trace],
      }),
      editorFlag: { isOn: async () => isEditorOn },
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

describe("given a check of the expected output the upgrade moved to an LLM judge", () => {
  const mapping = { output: { source: "output" }, expected_output: EXPECTED };

  /** @scenario "A moved online check still reads the fields it was given" */
  it.each(["ragas/bleu_score", "langevals/llm_answer_match"])(
    "hands the judge of %s the mapped expected output",
    async (evaluatorType) => {
      const checked = { ...mapping, input: { source: "input" } };
      const built = await dataFor({ mapping: checked, prompt: movedPromptOf(evaluatorType) });

      expect(built.data).toMatchObject({
        output: "It leaves in a day.",
        expected_output: "It ships tomorrow.",
      });
    },
  );

  /** @scenario "A judge's own prompt reads a mapped field that is empty on the trace" */
  it.each([[{}], [{ expected_output: "" }], [{ expected_output: null }]])(
    "hands over an empty expected output for the metadata %j",
    async (metadata) => {
      const trace = { ...TRACE, metadata };

      const built = await dataFor({ mapping, prompt: SAME_MEANING_PROMPT, trace });

      expect(built.data).toMatchObject({ output: "It leaves in a day.", expected_output: "" });
    },
  );

  /** @scenario "A judge reads an expected output mapped to an empty list as none" */
  it("hands over an empty list as no expected output, and a written [] as it is", async () => {
    const fromSpans = { ...mapping, expected_output: { source: "spans" } };
    const written = { ...TRACE, metadata: { expected_output: "[]" } };

    const empty = await dataFor({ mapping: fromSpans, prompt: SAME_MEANING_PROMPT });
    expect(empty.data).toMatchObject({ expected_output: "" });

    const kept = await dataFor({ mapping, prompt: SAME_MEANING_PROMPT, trace: written });
    expect(kept.data).toMatchObject({ expected_output: "[]" });
  });

  /** @scenario "A judge reads an empty list as the text it is with the new editor off" */
  it("hands over an empty list and the word null unchanged with the editor off", async () => {
    const fromSpans = { ...mapping, expected_output: { source: "spans" } };
    const trace = { ...TRACE, output: { value: "null" } };
    const run = { mapping: fromSpans, prompt: SAME_MEANING_PROMPT, trace };

    const before = await dataFor({ ...run, isEditorOn: false });
    expect(before.data).toMatchObject({ output: "null", expected_output: "[]" });
    expect(before).not.toHaveProperty("isNullText");

    const now = await dataFor(run);
    expect(now).toMatchObject({ data: { output: "null", expected_output: "" }, isNullText: true });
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

  /** @scenario "A trace is judged whichever side of a condition it takes" */
  it("hands over an empty fallback, whether its condition has a value or not", async () => {
    const prompt =
      "{% if expected_output %}{{expected_output}}{% else %}{{fallback}}{% endif %} {{output}}";
    const withFallback = { ...mapping, fallback: { source: "metadata", key: "fallback" } };
    const trace = { ...TRACE, metadata: {} };

    const built = await dataFor({ mapping: withFallback, prompt });
    expect(built.data).toMatchObject({ expected_output: "It ships tomorrow.", fallback: "" });

    const neither = await dataFor({ mapping: withFallback, prompt, trace });
    expect(neither.data).toMatchObject({ expected_output: "", fallback: "" });
  });
});

describe("given a conversation check the upgrade moved to an LLM judge", () => {
  /** @scenario "A moved online check still reads the fields it was given" */
  it("hands the judge the conversation its mapping reads", async () => {
    const built = await dataFor({
      mapping: { conversation: CONVERSATION },
      prompt: movedPromptOf("langevals/query_resolution"),
    });

    expect(JSON.stringify(built.data.conversation)).toContain("Where is my order?");
  });
});
