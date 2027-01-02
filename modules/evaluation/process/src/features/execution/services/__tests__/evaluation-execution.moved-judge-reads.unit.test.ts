/**
 * @vitest-environment node
 * What the judge of an older check is sent, before the upgrade moves the check and after.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { MappingState } from "@langwatch/dataset-contract";
import { LANGUAGE_DETECTION, retiredEvaluatorTypes } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  ALL_MAPPED,
  FRENCH,
  MODEL,
  type Saved,
  savedOf,
  setup,
  TEXTS,
} from "../../../../__tests__/support/moved-judge-runs.fixtures.ts";
import { guardrailDataOf } from "../../../../rules/guardrail-call.rules.ts";
import { judgeDraftTrace } from "../evaluation-draft-test-judge.service.ts";
import { withMappedInputs } from "../evaluation-draft-test-mapped.service.ts";
import type { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const CONVERSATION = [{ input: TEXTS.input, output: TEXTS.output }];

type Run = (input: { service: EvaluationExecutionService; saved: Saved }) => Promise<unknown>;

const lineage = { projectId: "project-1", evaluatorId: "evaluator-1", evaluatorVersion: 2 };
const online =
  (mappings: MappingState | null): Run =>
  ({ service, saved }) =>
    service.executeForTrace({
      ...lineage,
      ...saved,
      traceId: "trace-1",
      mappings,
      monitor: { id: "monitor-1", isGuardrail: false },
    });
const called: Run = ({ service, saved }) =>
  service.executeForData({
    ...lineage,
    ...saved,
    data: {
      type: "default",
      data: { ...TEXTS, conversation: JSON.stringify(CONVERSATION) },
    },
  });
const guarded: Run = ({ service, saved }) =>
  service.executeForData({
    ...lineage,
    ...saved,
    isGuardrail: true,
    data: guardrailDataOf({
      checkType: saved.evaluatorType,
      settings: saved.settings,
      sent: { ...TEXTS, conversation: CONVERSATION },
    }),
  });

/** One trace as Test it and a backtest on past traces judge it, for a draft of the saved judge. */
const tested =
  (mappings: MappingState | null): Run =>
  async ({ service, saved }) => {
    const { projectId, evaluatorId } = lineage;
    const by = { projectId, userId: "user-1" };
    const traces = createApiFixture<TraceApi>({ resolveViewerProtections: async () => ({}) });
    const [input] = await withMappedInputs({
      deps: { execution: service, traces },
      ...by,
      level: "trace",
      mapped: { ...saved, mappings, evaluatorId },
      hasVariables: false,
      mediaFor: saved.evaluatorType,
      traces: [{ traceId: "trace-1", variables: {} }],
    });
    if (!input) throw new Error("expected the trace");
    const runner = EvaluationVerdictRunService.create({ execution: service });
    const draft = { ...saved, evaluatorId, level: "trace", query: "SELECT 1", engine: null };
    return judgeDraftTrace({
      deps: { runner, costs: { recordEntry: async () => undefined } as never },
      ...by,
      draft: draft as Parameters<typeof judgeDraftTrace>[0]["draft"],
      signal: AbortSignal.timeout(10_000),
      input,
    });
  };

const PATHS: [string, Run][] = [
  ["online, with every field mapped", online(ALL_MAPPED)],
  ["online, with no saved mapping", online(null)],
  ["called with every field", called],
  ["as a guardrail, with every field", guarded],
];
const CHECKS: [string, string, Record<string, unknown>][] = [
  ...retiredEvaluatorTypes().map((type): [string, string, Record<string, unknown>] => [
    type,
    type,
    {},
  ]),
  [`${LANGUAGE_DETECTION} for French`, LANGUAGE_DETECTION, FRENCH],
  ["langevals/similarity of the input", "langevals/similarity", { field: "input", value: "Hi" }],
];
/** Without a mapping nothing gives a conversation, before the move or after. */
const hasNothingToRead = (type: string, path: string) =>
  type === "langevals/query_resolution" && path === "online, with no saved mapping";

describe("what the judge of an older check is sent", () => {
  const cases = CHECKS.flatMap(([name, type, settings]) =>
    PATHS.filter(([path]) => !hasNothingToRead(type, path)).map(
      ([path, run]) => [name, path, { type, settings, run }] as const,
    ),
  );

  /** @scenario "A moved check is sent the fields its check was sent" */
  it.each(cases)("%s, %s: is the same after the move", async (_name, _path, check) => {
    const { type, settings, run } = check;
    const { before, after } = savedOf(type, settings);
    // The hosted product never judged with it, before or after.
    const isSaas = type !== "openai/moderation";
    const old = setup({ writtenFor: [], isSaas });
    const moved = setup({ writtenFor: [type], isSaas });

    await run({ service: old.service, saved: before });
    await run({ service: moved.service, saved: after });

    expect(old.sent).toHaveLength(1);
    expect(moved.sent).toEqual(old.sent);
    // The question names every field that is sent, so no other one reaches the judge.
    expect(moved.sent[0]).not.toMatch(/# (Input|Output|Contexts)|THE WHOLE TRACE|agent of a shop/);
  });

  /** @scenario "Test it and a backtest send a moved check what its online run sends" */
  it.each([
    ["no saved mapping", null],
    ["every field mapped", ALL_MAPPED],
  ])("is the same in Test it and a backtest as online, with %s", async (_with, mappings) => {
    for (const type of retiredEvaluatorTypes()) {
      if (type === "langevals/query_resolution" && mappings === null) continue;
      const { after } = savedOf(type, {});
      const live = setup({ writtenFor: [type] });
      const test = setup({ writtenFor: [type] });

      await online(mappings)({ service: live.service, saved: after });
      await tested(mappings)({ service: test.service, saved: after });

      expect(live.sent).toHaveLength(1);
      expect(test.sent).toEqual(live.sent);
    }
  });

  /** @scenario "Test it and a backtest send a moved check what its online run sends" */
  it("reads the whole trace once the draft changes the question", async () => {
    const { after } = savedOf(LANGUAGE_DETECTION, {});
    const prompt = String(after.settings.prompt);
    const edited = { ...after, settings: { ...after.settings, prompt: `${prompt} Be strict.` } };
    const live = setup({ writtenFor: [] });
    const test = setup({ writtenFor: [] });

    await online(null)({ service: live.service, saved: edited });
    await tested(null)({ service: test.service, saved: edited });

    expect(test.sent).toEqual([expect.stringContaining("THE WHOLE TRACE")]);
    expect(live.sent).toEqual([expect.stringContaining("THE WHOLE TRACE")]);
  });

  /** @scenario "A moved check is sent the fields its check was sent" */
  it.each(PATHS)("%s: an input in Dutch stays out of a check for French", async (_path, run) => {
    const { after } = savedOf(LANGUAGE_DETECTION, FRENCH);
    const { service, sent } = setup({ writtenFor: [LANGUAGE_DETECTION] });

    await run({ service, saved: after });

    expect(sent).toEqual([expect.stringContaining(TEXTS.output)]);
    expect(sent[0]).not.toContain(TEXTS.input);
  });

  /** @scenario "A moved evaluation of a conversation saves with another model" */
  it("reads the same conversation once a member picks another model", async () => {
    const type = "langevals/query_resolution";
    const { after } = savedOf(type, {});
    const other = { ...after, settings: { ...after.settings, model: "openai/gpt-5-mini" } };
    const conversation = { type: "thread", source: "formatted_traces" };
    const run = online({ mapping: { conversation }, expansions: [] } as never);
    const { service, sent } = setup({ writtenFor: [type] });

    await run({ service, saved: after });
    await run({ service, saved: other });

    expect(sent[0]).toContain("THE THREAD");
    expect(sent[1]).toBe(sent[0]?.replace(MODEL, "openai/gpt-5-mini"));
  });

  /** @scenario "A moved check whose question a member changed reads as any LLM judge" */
  it.each(PATHS)(
    "%s: a judge with a question of its own reads the rest too",
    async (_path, run) => {
      const { after } = savedOf(LANGUAGE_DETECTION, FRENCH);
      const { service, sent } = setup({ writtenFor: [] });

      await run({ service, saved: after });

      expect(sent[0]).toMatch(/# Input/);
    },
  );
});
