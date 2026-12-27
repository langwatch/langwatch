/**
 * Why a judge being edited does not use an example it holds.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import {
  type EvaluatorEngine,
  EvaluatorExampleCorrectionGoneError,
  type JudgeExample,
} from "@langwatch/evaluator-contract";
import { DEFAULT_JUDGE, type JudgeDraft, judgeWriteOf } from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import {
  draftExampleRowsOf,
  examplesChangeOf,
  examplesChangeWordsOf,
  goneCorrectionsOf,
  NO_EXAMPLE_EDITS,
  rebasedExamplesOf,
  runsOnExamples,
  updatedExamplesOf,
  withSavedExamples,
  withStoredExamples,
} from "../judge-examples.ts";

const example = (annotationId: string, expected: JudgeExample["expected"]): JudgeExample => ({
  annotationId,
  variables: { output: "Try looking harder." },
  expected,
  note: "",
});

const examples = [
  example("verdict", { passed: false }),
  example("label", { label: "angry" }),
  example("low", { score: 0.5 }),
  example("high", { score: 5 }),
];

const wordsOf = (change: Partial<JudgeDraft>) =>
  Object.fromEntries(
    draftExampleRowsOf({ ...DEFAULT_JUDGE, examples, ...change }).map((row) => [
      row.annotationId,
      row.notUsed,
    ]),
  );

const OTHER_TYPE = "Not used with this result type";

describe("given a judge being edited that holds examples of every result type", () => {
  /** @scenario "An example says why the judge does not use it" */
  it("names the range a score is outside of", () => {
    expect(wordsOf({ resultType: "score", scoreMin: 0, scoreMax: 1 })).toEqual({
      verdict: OTHER_TYPE,
      label: OTHER_TYPE,
      low: "",
      high: "Not used: the judge scores from 0 to 1",
    });
  });

  /** @scenario "An example says why the judge does not use it" */
  it("says a label is not in the list, until it is", () => {
    const withLabels = (...names: string[]) =>
      wordsOf({
        resultType: "category",
        categories: names.map((name) => ({ name, description: "" })),
      });

    expect(withLabels("calm")).toMatchObject({
      verdict: OTHER_TYPE,
      label: "Not used: its answer is not in the list",
    });
    expect(withLabels("calm", "angry")).toMatchObject({ label: "" });
  });
});

const writeWith = (...held: JudgeExample[]) =>
  judgeWriteOf({
    judge: { ...DEFAULT_JUDGE, prompt: "Is {{output}} polite?", examples: held },
    variables: ["output"],
  });

describe("given a save that follows a version other than the one shown", () => {
  /** @scenario "The save dialog names the version the examples are compared with" */
  it("counts what is added and removed, and what keeps that version's correction", () => {
    const changed = { ...example("a", { passed: false }), note: "Rude" };
    const updated = updatedExamplesOf({
      from: writeWith(example("a", { passed: false }), example("gone", { passed: true })),
      to: writeWith(changed, example("new", { passed: true })),
    });
    expect(updated).toBe(1);
    const change = { add: [example("new", { passed: true })], remove: ["gone"] };
    expect(examplesChangeWordsOf({ change, updated, against: 2 })).toBe(
      "1 example added, 1 removed, compared with v2. 1 example keeps its newer correction from v2",
    );
    expect(examplesChangeWordsOf({ change: { add: [], remove: [] }, updated: 2, against: 2 })).toBe(
      "2 examples keep their newer correction from v2",
    );
  });

  /** @scenario "The save dialog names the version the examples are compared with" */
  it("says nothing when none changes", () => {
    const same = writeWith(example("a", { passed: false }));
    expect(updatedExamplesOf({ from: same, to: same })).toBe(0);
    expect(examplesChangeWordsOf({ change: { add: [], remove: [] }, against: 2 })).toBe("");
  });
});

describe("given an example whose correction changed since the judge was saved", () => {
  const before = example("a", { passed: false });
  const after = example("a", { passed: true });
  const from = writeWith(before);
  const to = writeWith(after);

  /** @scenario "An example taken out and added again is sent with its new answer" */
  it("sends it as an updated example", () => {
    const change = examplesChangeOf({ from, to });
    expect(change).toEqual({ add: [after], remove: [] });
    const updated = updatedExamplesOf({ from, to });
    expect(examplesChangeWordsOf({ change, updated })).toBe("1 example updated");
  });

  /** @scenario "An example taken out and added again is sent with its new answer" */
  it("leaves it to a later version, which has the newer correction", () => {
    const past = { known: new Set(["a"]) };
    expect(examplesChangeOf({ from, to, past })).toEqual({ add: [], remove: [] });
  });

  /** @scenario "The editor shows the answers a save stored" */
  it("holds the stored answer, unless it was edited while the save ran", () => {
    const saved: JudgeDraft = { ...DEFAULT_JUDGE, examples: [before] };
    const write = withStoredExamples({ write: from, stored: to });
    expect(withSavedExamples({ judge: saved, saved, write }).examples).toEqual([after]);

    const edited = { ...before, note: "Curt" };
    const judge = { ...saved, examples: [edited] };
    expect(withSavedExamples({ judge, saved, write }).examples).toEqual([edited]);
  });
});

describe("given the versions of a saved judge", () => {
  const taught: EvaluatorEngine | null | undefined = writeWith(
    example("a", { passed: false }),
  ).engine;
  const versions = [{ version: 2 }, { version: 1, engine: taught }];
  const labels = [{ label: "production", version: 1 }];

  /** @scenario "Test it names the saved judge only when it holds examples" */
  it("reads the label's version, or the latest without a label", () => {
    expect(runsOnExamples({ label: "production", versions, labels })).toBe(true);
    expect(runsOnExamples({ label: undefined, versions, labels })).toBe(false);
    expect(runsOnExamples({ label: undefined, versions: [], labels: [] })).toBe(false);
  });
});

describe("given examples edited while one version and then another is shown", () => {
  const taught = example("taught", { passed: false });
  const mine = example("mine", { passed: false });
  const idsOf = (examples: readonly JudgeExample[]) => examples.map((it) => it.annotationId);

  /** @scenario "An example taken out stays out after looking at another version" */
  it("keeps what was taken out and what was added on the way back", () => {
    const past = rebasedExamplesOf({
      held: [mine],
      from: [taught],
      to: [],
      edits: NO_EXAMPLE_EDITS,
    });
    expect(idsOf(past.examples)).toEqual(["mine"]);

    const back = rebasedExamplesOf({
      held: past.examples,
      from: [],
      to: [taught],
      edits: past.edits,
    });
    expect(idsOf(back.examples)).toEqual(["mine"]);
  });

  /** @scenario "An example taken out stays out after looking at another version" */
  it("shows it again once the member adds it on the other version", () => {
    const { edits } = rebasedExamplesOf({
      held: [],
      from: [taught],
      to: [],
      edits: NO_EXAMPLE_EDITS,
    });
    const back = rebasedExamplesOf({ held: [taught], from: [], to: [taught], edits });
    expect(idsOf(back.examples)).toEqual(["taught"]);
  });

  /** @scenario "An example taken out stays out after looking at another version" */
  it("keeps an example added that a version passed on the way holds too", () => {
    const past = rebasedExamplesOf({
      held: [mine],
      from: [],
      to: [mine],
      edits: NO_EXAMPLE_EDITS,
    });
    const back = rebasedExamplesOf({
      held: past.examples,
      from: [mine],
      to: [],
      edits: past.edits,
    });
    expect(idsOf(back.examples)).toEqual(["mine"]);
  });
});

describe("given a save that was refused", () => {
  /** @scenario "An example whose correction is gone leaves the draft" */
  it("names the corrections that are gone, and none for another failure", () => {
    const gone = new EvaluatorExampleCorrectionGoneError({
      evaluatorId: "evaluator_1",
      annotationIds: ["a", "b"],
    });
    expect(goneCorrectionsOf(gone)).toEqual(["a", "b"]);
    expect(goneCorrectionsOf(new Error("write_failed"))).toEqual([]);
  });
});
