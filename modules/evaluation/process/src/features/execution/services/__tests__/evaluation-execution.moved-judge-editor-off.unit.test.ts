/**
 * @vitest-environment node
 * How a run that lacks a field ends with the new editor off: by an older check's id, and by the
 * judge the upgrade moved it to.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { getEvaluatorDataForParams } from "@langwatch/evaluation-contract";
import {
  LANGUAGE_DETECTION,
  retiredEvaluatorDefinitions,
  retiredEvaluatorTypes,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  ALL_MAPPED,
  FRENCH,
  type Saved,
  savedOf,
  setup,
  TEXTS,
  TRACE,
} from "../../../../__tests__/support/moved-judge-runs.fixtures.ts";
import { failOnApplied } from "../../../../rules/evaluation-llm-judge.rules.ts";
import { INTERNAL_PROTECTIONS } from "../../../../rules/evaluation-read-protections.rules.ts";
import { guardrailDataOf } from "../../../../rules/guardrail-call.rules.ts";
import type { EvaluationExecutionService } from "../evaluation-execution.service.ts";

type Fields = Record<string, unknown>;
type Mappings = Parameters<EvaluationExecutionService["executeForTrace"]>[0]["mappings"];
type Run = (input: {
  service: EvaluationExecutionService;
  saved: Saved;
  sent: Fields;
}) => Promise<unknown>;

const lineage = { projectId: "project-1", evaluatorId: "evaluator-1", evaluatorVersion: 2 };
const ALL: Fields = { ...TEXTS, conversation: [{ input: TEXTS.input, output: TEXTS.output }] };
const FIELDS = Object.keys(ALL);
const LISTS = new Set(["contexts", "conversation"]);

/** Each field left out, blank or null, then the input with the output, then all of them. */
const LACKS = [...FIELDS.map((field) => [field]), ["input", "output"], FIELDS].flatMap((fields) =>
  (["missing", "blank", "null"] as const).map((how) => ({ fields, how })),
);
type Lack = (typeof LACKS)[number];

function sentWithout({ fields, how }: Lack): Fields {
  const kept = Object.entries(ALL).filter(([field]) => !fields.includes(field));
  const blankOf = (field: string) => (LISTS.has(field) ? [] : "  ");
  const given = (field: string) => (how === "null" ? null : blankOf(field));
  const lacking = how === "missing" ? [] : fields.map((field) => [field, given(field)]);
  return Object.fromEntries([...kept, ...lacking]);
}

function traceOf({ input, output, ...metadata }: Fields): Trace {
  const text = (value: unknown) => (typeof value === "string" ? { value } : undefined);
  return { ...TRACE, input: text(input), output: text(output), metadata } as Trace;
}

/** What a list source, such as the contexts, gives a trace without one. */
const EXPECTED_FROM_LIST = {
  mapping: {
    output: { source: "output" },
    expected_output: { source: "contexts" },
  },
  expansions: [],
} as never;
const online =
  (mappings: Mappings): Run =>
  ({ service, saved }) =>
    service.executeForTrace({
      ...lineage,
      ...saved,
      traceId: "trace-1",
      mappings,
      monitor: { id: "monitor-1", isGuardrail: false },
    });
const rescored: Run = ({ service, saved }) =>
  service.rescoreTrace({
    input: { ...lineage, ...saved, traceId: "trace-1", mappings: ALL_MAPPED },
    protections: INTERNAL_PROTECTIONS,
  });
const atGateway: Run = ({ service, saved, sent }) => {
  const data = Object.fromEntries(
    Object.entries(sent).map(([field, value]) => [
      field,
      Array.isArray(value) ? JSON.stringify(value) : (value ?? ""),
    ]),
  );
  return service.executeForData({
    ...lineage,
    ...saved,
    guardrailDirection: "request",
    data: { type: "default", data },
  });
};
/** A guardrail over the API that blocks what was not judged: a judge gets the conversation too. */
const failsClosed: Run = ({ service, saved, sent }) => {
  const data = guardrailDataOf({ checkType: saved.evaluatorType, settings: saved.settings, sent });
  return service.executeForData({ ...lineage, ...saved, isGuardrail: true, data });
};
/** The API refuses a call by the old id without a required field before it runs the check. */
const overApi =
  (isGuardrail: boolean): Run =>
  ({ service, saved, sent }) => {
    const { evaluatorType } = saved;
    const data = getEvaluatorDataForParams(evaluatorType, sent);
    const [definition] = retiredEvaluatorDefinitions(evaluatorType);
    const missing = definition?.requiredFields.find((field) => (data.data[field] ?? "") === "");
    if (missing) return Promise.reject({ code: "evaluator_missing_field", field: missing });
    return service.executeForData({ ...lineage, ...saved, isGuardrail, data });
  };

const PATHS: [string, Run][] = [
  ["online, with every field mapped", online(ALL_MAPPED)],
  ["online, with no saved mapping", online(null)],
  ["online, with a list as its expected output", online(EXPECTED_FROM_LIST)],
  ["scored again", rescored],
  ["over the evaluate API", overApi(false)],
  ["as a guardrail over the API", overApi(true)],
  ["at the gateway", atGateway],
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

/** How the run ended and what each model call was sent; the judge's own words are left out. */
async function endOf({
  run,
  writtenFor,
  saved,
  lack,
  sent = sentWithout(lack),
  isEditorOn = false,
  isJudgeDown = false,
}: {
  run: Run;
  writtenFor: string[];
  saved: Saved;
  lack: Lack;
  sent?: Fields;
  isEditorOn?: boolean;
  isJudgeDown?: boolean;
}) {
  // The hosted product never judged moderation, before or after.
  const isSaas = ![saved.evaluatorType, ...writtenFor].includes("openai/moderation");
  const trace = traceOf(sent);
  const options = { writtenFor, isSaas, isEditorOn, trace, isJudgeDown };
  const { service, sent: asked, switches } = setup(options);
  switches.isBlocking = isEditorOn;
  const ended = await run({ service, saved, sent }).then(
    (result) => {
      const applied = failOnApplied({
        engine: saved.engine,
        result: result as SingleEvaluationResult,
      });
      const { status, details, passed }: Fields = applied;
      return { status, passed, details: status === "processed" ? undefined : details };
    },
    (error: { code: string; field?: string; message?: string; meta?: { field?: string } }) => ({
      refused: error.code,
      field: error.field ?? error.meta?.field,
    }),
  );
  return { ...lack, ended, asked };
}

describe("a run that lacks a field, with the new editor off", () => {
  const cases = CHECKS.flatMap(([name, type, settings]) =>
    PATHS.map(([path, run]) => [name, path, { type, settings, run }] as const),
  );

  /** @scenario "With the new editor off a moved check ends a run that lacks a field as before" */
  it.each(cases)("%s, %s: ends the same after the move", async (_name, _path, check) => {
    const { type, settings, run } = check;
    const { before, after } = savedOf(type, settings);
    const endsOf = (saved: Saved, writtenFor: string[]) =>
      Promise.all(LACKS.map((lack) => endOf({ run, writtenFor, saved, lack })));

    const old = await endsOf(before, []);

    expect(await endsOf(after, [type])).toEqual(old);
    // Every path has a run its judge was asked about, or none where nothing maps what it reads.
    expect(old).toHaveLength(LACKS.length);
  });

  /** @scenario "With the new editor off a guardrail on a moved check whose judge fails answers as before" */
  it.each(cases)("%s, %s: fails the same after the move", async (_name, _path, check) => {
    const { type, settings, run } = check;
    const { before, after } = savedOf(type, settings);
    const shared = { run, lack: { fields: [], how: "missing" } as Lack, isJudgeDown: true };

    const old = await endOf({ ...shared, saved: before, writtenFor: [] });

    expect(await endOf({ ...shared, saved: after, writtenFor: [type] })).toEqual(old);
  });

  const skipped = (details: string) => ({ status: "skipped", details });
  const refused = (field: string) => ({ refused: "evaluator_missing_field", field });
  const noLanguage = skipped(
    "Skipped: there is no input to compare the output with, and no expected language is set.",
  );
  /** @scenario "With the new editor off a moved check ends a run that lacks a field as before" */
  it.each([
    [LANGUAGE_DETECTION, "input", online(ALL_MAPPED), noLanguage],
    [LANGUAGE_DETECTION, "output", online(ALL_MAPPED), refused("output")],
    [LANGUAGE_DETECTION, "input", atGateway, noLanguage],
    ["ragas/bleu_score", "expected_output", online(ALL_MAPPED), refused("expected_output")],
    [
      "ragas/rouge_score",
      "expected_output",
      online(EXPECTED_FROM_LIST),
      refused("expected_output"),
    ],
    ["langevals/similarity", "output", online(ALL_MAPPED), skipped("No content to evaluate")],
    ["langevals/query_resolution", "conversation", online(ALL_MAPPED), refused("conversation")],
  ])("%s without its %s does not ask its judge", async (type, field, run, ended) => {
    const { after } = savedOf(type, {});
    const fields = [field, "contexts"];
    for (const how of ["missing", "blank", "null"] as const) {
      const lack = { fields, how };

      expect(await endOf({ run, writtenFor: [type], saved: after, lack })).toEqual({
        ...lack,
        ended,
        asked: [],
      });
    }
  });

  const judged = expect.objectContaining({ status: "processed" });
  const noTurns = skipped("Skipped: the conversation is empty.");
  const [asGuardrail, mapped] = [{ off: overApi(true), on: failsClosed }, online(ALL_MAPPED)];
  const fromList = online(EXPECTED_FROM_LIST);
  /** @scenario "The new editor decides how a moved check reads an empty list and the word null" */
  it.each([
    ["langevals/query_resolution", { conversation: [] }, asGuardrail, noTurns, noTurns],
    ["langevals/query_resolution", {}, asGuardrail, judged, judged],
    [
      "ragas/bleu_score",
      { contexts: [] },
      { off: fromList, on: fromList },
      refused("expected_output"),
      refused("expected_output"),
    ],
    ["langevals/llm_answer_match", { output: "null" }, { off: mapped, on: mapped }, judged, judged],
  ])("%s with %j: as its old id with the editor off", async (type, given, run, off, on) => {
    const { before, after } = savedOf(type, {});
    const sent = { ...ALL, ...given };
    const shared = { lack: { fields: [], how: "missing" } as Lack, sent };
    const asMoved = { ...shared, saved: after, writtenFor: [type] };

    const old = await endOf({ ...shared, run: run.off, saved: before, writtenFor: [] });
    const moved = await endOf({ ...asMoved, run: run.off });
    const withEditor = await endOf({ ...asMoved, run: run.on, isEditorOn: true });

    expect(moved).toEqual(old);
    expect(moved.ended).toEqual(off);
    expect(withEditor.ended).toEqual(on);
    expect(withEditor.asked).toHaveLength(on === judged ? 1 : 0);
  });

  /** @scenario "With the new editor off a guardrail on a moved check answers without the field" */
  it("judges at the gateway without the input once a member changed the question", async () => {
    const { after } = savedOf(LANGUAGE_DETECTION, {});
    const lack = { fields: ["input"], how: "missing" } as const;

    const { ended, asked } = await endOf({
      run: atGateway,
      writtenFor: [],
      saved: after,
      lack: { ...lack, fields: [...lack.fields] },
    });

    expect(ended).toMatchObject({ status: "processed" });
    expect(asked).toHaveLength(1);
  });
});
