/**
 * @see specs/experiment-result-feedback.feature
 */
import {
  ExperimentNotFoundError,
  RESULT_FEEDBACK_CATEGORY_MAX_LENGTH,
  resultFeedbackCategorySchema,
  RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT,
  setResultFeedbackInputSchema,
  ExperimentResultChangedError,
  ExperimentResultFeedbackNotFoundError,
  ExperimentResultNotStoredError,
} from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  newRunHistory,
  PROJECT,
  EXPERIMENT,
  storeCell,
} from "../../__tests__/support/stored-cells.ts";
import type { ExperimentPeopleRepository } from "../../repositories/experiment-people.repository.ts";
import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import { MemoryExperimentRunRepository } from "../../repositories/memory/memory.experiment-run.repository.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../repositories/memory/memory.experiment.repositories.ts";
import {
  getResultKey,
  type StoredResultCell,
} from "../../rules/experiment-result-feedback-key.rules.ts";
import { ExperimentResultFeedbackService } from "../experiment-result-feedback.service.ts";
import type { ExperimentService } from "../experiment.service.ts";

const ANA = { id: "user_ana" };
const BEN = { id: "user_ben" };

const cell = (overrides: Partial<StoredResultCell> = {}): StoredResultCell => ({
  rowIndex: 0,
  targetId: "target_a",
  traceId: "trace_1",
  entry: { question: "Hi" },
  predicted: { output: "Hello" },
  ...overrides,
});

/** The real run history, never to be read: listing with no verdicts must not touch the run. */
class UnreadableRuns extends MemoryExperimentRunRepository {
  static override create(): UnreadableRuns {
    return new UnreadableRuns(MemoryExperimentWorkflowVersionRepository.create());
  }

  override findStoredCells(): never {
    throw new Error("the run was read");
  }
}

/** Runs by id, each holding the cells it stored, over the memory twins of the repositories. */
async function build(
  initial: Record<string, StoredResultCell[]> = {},
  rows: MemoryExperimentRunRepository = newRunHistory(),
  people: Pick<ExperimentPeopleRepository, "namesOf"> = {
    namesOf: async (ids) =>
      ids.filter((id) => id !== "user_gone").map((id) => ({ id, name: `Name of ${id}` })),
  },
  /** Runs right after a verdict is written, as an erasure of the trace could. */
  afterWrite: () => Promise<void> = async () => {},
) {
  const store = async (runId: string, cells: StoredResultCell[], at = 0, experimentId?: string) => {
    for (const item of cells) {
      await storeCell({ rows, runId, cell: item, at, ...(experimentId ? { experimentId } : {}) });
    }
  };
  let at = 0;
  for (const [runId, cells] of Object.entries(initial)) await store(runId, cells, (at += 1));
  const feedback = MemoryExperimentResultFeedbackRepository.create();
  const write = feedback.upsert.bind(feedback);
  feedback.upsert = async (input) => {
    const row = await write(input);
    await afterWrite();
    return row;
  };
  let next = 0;
  const service = ExperimentResultFeedbackService.create({
    feedback,
    runs: rows,
    experiments: createApiFixture<ExperimentService>({
      getById: async ({ projectId, id }) => {
        if (projectId !== PROJECT || id !== EXPERIMENT) throw new ExperimentNotFoundError(id);
        return {} as never;
      },
    }),
    people: createApiFixture<ExperimentPeopleRepository>(people),
    newId: () => `feedback_${++next}`,
  });
  return { service, feedback, store };
}

const rate = (
  service: ExperimentResultFeedbackService,
  by: { id: string },
  overrides: Partial<Parameters<ExperimentResultFeedbackService["set"]>[0]> = {},
) =>
  service.set(
    {
      projectId: PROJECT,
      experimentId: EXPERIMENT,
      runId: "run_1",
      rowIndex: 0,
      targetId: "target_a",
      traceId: "trace_1",
      verdict: "down",
      ...overrides,
    },
    by,
  );

/** Verdicts are told apart by the millisecond they were written in. */
const later = () => new Promise((resolve) => setTimeout(resolve, 2));

const withCategory = (category: string) => ({
  projectId: PROJECT,
  experimentId: EXPERIMENT,
  runId: "run_1",
  rowIndex: 0,
  targetId: "target_a",
  traceId: null,
  verdict: "up",
  category,
});

const list = (service: ExperimentResultFeedbackService, runId = "run_1") =>
  service.list({ projectId: PROJECT, experimentId: EXPERIMENT, runId });

describe("ExperimentResultFeedbackService", () => {
  /** @scenario "A person gives a thumb and a comment on a stored output" */
  it("stores a thumb with a trimmed comment and lists it with its author", async () => {
    const { service } = await build({ run_1: [cell()] });

    const saved = await rate(service, ANA, { comment: "  Too curt  " });
    const { entries } = await list(service);

    expect(saved).toMatchObject({ verdict: "down", comment: "Too curt", isStoredInRun: true });
    expect(entries).toEqual([saved]);
    expect(entries[0]?.author).toEqual({ id: ANA.id, name: "Name of user_ana" });
  });

  /** @scenario "A failed author lookup never turns a saved verdict into a refusal" */
  it("saves nothing when the author lookup fails, so the refusal is true", async () => {
    const { service, feedback } = await build({ run_1: [cell()] }, undefined, {
      namesOf: async () => {
        throw new Error("people unavailable");
      },
    });

    await expect(rate(service, ANA)).rejects.toThrow("people unavailable");
    expect(feedback.findEvery()).toHaveLength(0);
  });

  /** @scenario "A verdict written while its trace is erased does not survive the erasure" */
  it("takes back a verdict whose output was erased between the read and the write", async () => {
    const rows = newRunHistory();
    const { service, feedback } = await build({ run_1: [cell()] }, rows, undefined, async () => {
      await rows.eraseTraces({ tenantId: PROJECT, traceIds: ["trace_1"] });
    });

    await expect(rate(service, ANA)).rejects.toBeInstanceOf(ExperimentResultNotStoredError);
    expect(feedback.findEvery()).toHaveLength(0);
  });

  /** @scenario "Setting again changes the same verdict and keeps one per person" */
  it("keeps one verdict per person and the first id", async () => {
    const { service, feedback } = await build({ run_1: [cell()] });

    const first = await rate(service, ANA, { comment: "meh" });
    const second = await rate(service, ANA, { verdict: "up", comment: "  " });

    expect(feedback.findEvery()).toHaveLength(1);
    expect(second).toMatchObject({ id: first.id, verdict: "up", comment: null });
  });

  /** @scenario "A rating sent without a comment keeps the saved comment" */
  it("keeps the saved comment when none is sent and clears it on an empty one", async () => {
    const { service } = await build({ run_1: [cell()] });
    await rate(service, ANA, { comment: "Too curt" });

    const kept = await rate(service, ANA, { verdict: "up" });
    const cleared = await rate(service, ANA, { verdict: "up", comment: "" });

    expect(kept.comment).toBe("Too curt");
    expect(cleared.comment).toBeNull();
  });

  /** @scenario "A person puts a category on a stored output" */
  it("stores a trimmed category with the verdict and lists it", async () => {
    const { service } = await build({ run_1: [cell()] });

    const { category } = setResultFeedbackInputSchema.parse(withCategory("  Wrong tone  "));
    const saved = await rate(service, ANA, { category });
    const { entries } = await list(service);

    expect(saved).toMatchObject({ verdict: "down", category: "Wrong tone" });
    expect(entries).toEqual([saved]);
  });

  /** @scenario "A rating sent without a category keeps the saved category" */
  it("keeps the saved category when none is sent and clears it on an empty one", async () => {
    const { service } = await build({ run_1: [cell()] });
    await rate(service, ANA, { category: "Wrong tone" });

    const kept = await rate(service, ANA, { verdict: "up" });
    const cleared = await rate(service, ANA, { verdict: "up", category: "" });

    expect(kept.category).toBe("Wrong tone");
    expect(cleared.category).toBeNull();
  });

  /** @scenario "A category longer than the limit is refused" */
  it("refuses a category over the limit", () => {
    const longest = "x".repeat(RESULT_FEEDBACK_CATEGORY_MAX_LENGTH);

    expect(setResultFeedbackInputSchema.validate(withCategory(longest))).toBe(true);
    expect(setResultFeedbackInputSchema.validate(withCategory(`${longest}x`))).toBe(false);
  });

  /** @scenario "A category is cleaned at the boundary before its length is counted" */
  it("trims and collapses spaces before counting the limit", () => {
    const fits = "x".repeat(RESULT_FEEDBACK_CATEGORY_MAX_LENGTH - 2);

    expect(setResultFeedbackInputSchema.parse(withCategory(`  Wrong   tone  `)).category).toBe(
      "Wrong tone",
    );
    expect(setResultFeedbackInputSchema.parse(withCategory(`  ${fits}  `)).category).toBe(fits);
    expect(setResultFeedbackInputSchema.parse(withCategory("   ")).category).toBe("");
  });

  /** @scenario "A category with invisible, control or line-break characters is refused" */
  it.each([
    ["a zero-width space", "\u200B"],
    ["a zero-width space then a tab", "\u200B\t"],
    ["a tab", "a\tb"],
    ["a line break", "line one\nline two"],
    ["a carriage return", "a\rb"],
    ["a line separator", "a\u2028b"],
    ["a paragraph separator", "a\u2029b"],
    ["a right-to-left mark", "a\u200Fb"],
    ["a byte-order mark", "\uFEFFa"],
  ])("refuses a category holding %s", (_, text) => {
    expect(setResultFeedbackInputSchema.validate(withCategory(text))).toBe(false);
  });

  /** @scenario "A joined emoji is a valid category" */
  it.each([
    ["a joined emoji", "\u{1F469}\u200D\u{1F4BB} reviewer"],
    ["an emoji with a variation selector", "\u2764\uFE0F"],
    ["a skin tone emoji", "\u{1F44D}\u{1F3FD} ok"],
  ])("accepts %s", (_, text) => {
    expect(setResultFeedbackInputSchema.parse(withCategory(text)).category).toBe(text);
  });

  /** @scenario "A joined emoji is a valid category" */
  it.each([
    ["a joiner between letters", "a\u200Db"],
    ["a leading joiner", "\u200D\u{1F4BB}"],
    ["a trailing joiner", "\u{1F4BB}\u200D"],
  ])("refuses %s", (_, text) => {
    expect(setResultFeedbackInputSchema.validate(withCategory(text))).toBe(false);
  });

  /** @scenario "A category with no visible character is refused" */
  it.each([
    ["a Hangul filler", "\u3164"],
    ["a braille blank", "\u2800"],
    ["Hangul choseong and jungseong fillers", "\u115F\u1160"],
    ["a halfwidth Hangul filler", "\uFFA0"],
    ["a lone combining mark", "\u0301"],
    ["a lone variation selector", "\uFE0F"],
    ["fillers with spaces", " \u3164 \u2800 "],
  ])("refuses a category of only %s", (_, text) => {
    expect(setResultFeedbackInputSchema.validate(withCategory(text))).toBe(false);
    expect(resultFeedbackCategorySchema.validate(text)).toBe(false);
  });

  /** @scenario "A category with no visible character is refused" */
  it("keeps a visible letter with its mark and still clears on empty text", () => {
    expect(setResultFeedbackInputSchema.parse(withCategory("e\u0301")).category).toBe("e\u0301");
    expect(setResultFeedbackInputSchema.parse(withCategory("")).category).toBe("");
    expect(resultFeedbackCategorySchema.validate("  ")).toBe(true);
  });

  /** @scenario "A person puts a category on a stored output" */
  it("leaves cleaning to the boundary and turns an empty category into none", async () => {
    const { service } = await build({ run_1: [cell()] });
    await rate(service, ANA, { category: "Wrong tone" });

    const cleared = await rate(service, ANA, { category: "" });

    expect(cleared.category).toBeNull();
  });

  /** @scenario "Two people give different categories on one output" */
  it("keeps each person's own category on one output", async () => {
    const { service } = await build({ run_1: [cell()] });

    await rate(service, ANA, { category: "Wrong tone" });
    await rate(service, BEN, { category: "Too long" });
    const { entries } = await list(service);

    expect(Object.fromEntries(entries.map((entry) => [entry.author?.id, entry.category]))).toEqual({
      user_ana: "Wrong tone",
      user_ben: "Too long",
    });
  });

  /** @scenario "The categories already used in the experiment are offered as suggestions" */
  it("offers each category used in the experiment once, newest first", async () => {
    const { service } = await build({
      run_1: [cell(), cell({ rowIndex: 1, traceId: "trace_2" })],
      run_2: [cell({ rowIndex: 0, traceId: "trace_3" })],
    });

    await rate(service, ANA, { category: "Wrong tone" });
    await later();
    await rate(service, BEN, { rowIndex: 1, traceId: "trace_2", category: "Too long" });
    await later();
    await rate(service, BEN, { runId: "run_2", traceId: "trace_3", category: "wrong tone" });
    await later();
    await rate(service, ANA, { rowIndex: 1, traceId: "trace_2", verdict: "up" });

    expect((await list(service)).categories).toEqual(["wrong tone", "Too long"]);
    expect((await list(service, "run_2")).categories).toEqual(["wrong tone", "Too long"]);
  });

  /** @scenario "The categories already used in the experiment are offered as suggestions" */
  it("still offers a category whose output a later run replaced", async () => {
    const { service, store } = await build({ run_1: [cell()] });
    await rate(service, ANA, { category: "Wrong tone" });
    await store("run_2", [cell({ predicted: { output: "Changed" } })], 2);

    const { entries, categories } = await list(service, "run_2");

    expect(entries).toEqual([]);
    expect(categories).toEqual(["Wrong tone"]);
  });

  /** @scenario "The categories already used in the experiment are offered as suggestions" */
  it("offers at most the newest categories", async () => {
    const cells = Array.from({ length: RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT + 1 }, (_, i) =>
      cell({ rowIndex: i, traceId: `trace_${i}` }),
    );
    const { service } = await build({ run_1: cells });

    for (const [i] of cells.entries()) {
      await rate(service, ANA, { rowIndex: i, traceId: `trace_${i}`, category: `Category ${i}` });
      await later();
    }
    const { categories } = await list(service);

    expect(categories).toHaveLength(RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT);
    expect(categories[0]).toBe(`Category ${RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT}`);
  });

  /** @scenario "Two people rate the same output and both verdicts show" */
  it("lists both people's verdicts", async () => {
    const { service } = await build({ run_1: [cell()] });

    await rate(service, ANA);
    await rate(service, BEN, { verdict: "up" });
    const { entries } = await list(service);

    expect(
      entries
        .map((entry) => entry.author?.id)
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([ANA.id, BEN.id]);
  });

  /** @scenario "A person removes only their own verdict" */
  it("refuses to remove someone else's verdict as not found", async () => {
    const { service, feedback } = await build({ run_1: [cell()] });
    const theirs = await rate(service, ANA);

    await expect(
      service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: theirs.id }, BEN),
    ).rejects.toBeInstanceOf(ExperimentResultFeedbackNotFoundError);
    expect(feedback.findEvery()).toHaveLength(1);

    await service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: theirs.id }, ANA);
    expect(feedback.findEvery()).toHaveLength(0);
  });

  /** @scenario "An output the run has not stored yet is refused as retryable" */
  it("refuses an output the run has not stored", async () => {
    const { service } = await build({ run_1: [] });

    const refusal = await rate(service, ANA).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ExperimentResultNotStoredError);
    expect((refusal as ExperimentResultNotStoredError).retryable).toBe(true);
  });

  /** @scenario "An output stored by another run of the experiment is rated in that run" */
  it("rates a traced output stored by another run and keeps that run's id", async () => {
    const { service, feedback } = await build({ run_1: [], run_0: [cell()] });

    const saved = await rate(service, ANA);

    expect(saved).toMatchObject({ runId: "run_0", traceId: "trace_1" });
    expect(feedback.findEvery()).toHaveLength(1);
  });

  it("rates the newest run's output when several other runs hold the trace", async () => {
    const { service, store } = await build({ run_1: [] });
    await store("run_0", [cell()], 10);
    await store("run_2", [cell()], 20);

    const saved = await rate(service, ANA);

    expect(saved.runId).toBe("run_2");
  });

  /** @scenario "A shared trace on several rows is never guessed across runs" */
  it("refuses to guess a row when the trace is shared and the run lacks the cell", async () => {
    const { service, feedback } = await build({
      run_1: [],
      run_0: [cell({ rowIndex: 1 }), cell({ rowIndex: 2 })],
    });

    await expect(rate(service, ANA)).rejects.toBeInstanceOf(ExperimentResultChangedError);
    expect(feedback.findEvery()).toHaveLength(0);
  });

  it("takes the asked row when a shared trace is found in another run", async () => {
    const { service } = await build({
      run_1: [],
      run_0: [cell({ rowIndex: 1 }), cell({ rowIndex: 0 })],
    });

    const saved = await rate(service, ANA);

    expect(saved).toMatchObject({ runId: "run_0", rowIndex: 0 });
  });

  /** @scenario "A trace of another experiment is still refused" */
  it("refuses a trace that only another experiment stored", async () => {
    const { service, store } = await build({ run_1: [] });
    await store("run_9", [cell()], 1, "experiment_other");

    await expect(rate(service, ANA)).rejects.toBeInstanceOf(ExperimentResultNotStoredError);
  });

  /** @scenario "A traceless rating of a cell that now has a trace is refused as changed" */
  it("refuses a traceless rating of a traced cell", async () => {
    const { service } = await build({ run_1: [cell()] });

    await expect(rate(service, ANA, { traceId: null })).rejects.toBeInstanceOf(
      ExperimentResultChangedError,
    );
  });

  /** @scenario "The server stores the row and trace it read, not the ones it was told" */
  it("stores the stored row of a traced cell", async () => {
    const { service } = await build({ run_1: [cell({ rowIndex: 3 })] });

    const saved = await rate(service, ANA, { rowIndex: 0 });

    expect(saved.rowIndex).toBe(3);
  });

  /** @scenario "A rerun of the cell hides its old verdict" */
  it("hides a verdict once the cell stores another output", async () => {
    const { service, store } = await build({ run_1: [cell()] });
    await rate(service, ANA);

    await store("run_2", [cell({ traceId: "trace_2", predicted: { output: "new" } })], 10);

    const rerun = await list(service, "run_2");
    expect(rerun.entries.filter((entry) => entry.isStoredInRun)).toEqual([]);
    expect((await list(service, "run_1")).entries).toHaveLength(1);
  });

  /** @scenario "Rerunning another cell or only an evaluator keeps the verdict" */
  it("lists the verdict for a run that carried the output over", async () => {
    const { service, store } = await build({ run_1: [cell()] });
    await rate(service, ANA);

    await store("run_2", [cell()], 10);

    expect((await list(service, "run_2")).entries).toHaveLength(1);
  });

  /** @scenario "A repeated run keeps one verdict per repetition" */
  it("does not share a verdict between two rows with the same text", async () => {
    const twins = [cell({ rowIndex: 0, traceId: null }), cell({ rowIndex: 1, traceId: null })];
    const { service } = await build({ run_1: twins });

    await rate(service, ANA, { rowIndex: 0, traceId: null });
    const { entries } = await list(service);

    expect(entries.map((entry) => entry.rowIndex)).toEqual([0]);
    expect(getResultKey(twins[0] as StoredResultCell)).not.toBe(
      getResultKey(twins[1] as StoredResultCell),
    );
  });

  /** @scenario "A traced verdict stays listed while its cell is still being stored" */
  it("lists a traced verdict as not yet stored while the run lags", async () => {
    const { service, store } = await build({ run_1: [cell()] });
    await rate(service, ANA);

    await store("run_2", [], 10);
    const { entries } = await list(service, "run_2");

    expect(entries).toHaveLength(1);
    expect(entries[0]?.isStoredInRun).toBe(false);
  });

  /** @scenario "An untraced verdict whose cell is not stored is not listed" */
  it("drops a traceless verdict whose cell is not stored", async () => {
    const { service, store } = await build({ run_1: [cell({ traceId: null })] });
    await rate(service, ANA, { traceId: null });

    await store("run_2", [], 10);

    expect((await list(service, "run_2")).entries).toEqual([]);
  });

  /** @scenario "With no feedback the run is not read at all" */
  it("does not read the run when nobody rated anything", async () => {
    const { service } = await build({ run_1: [cell()] }, UnreadableRuns.create());

    expect(await list(service)).toEqual({ entries: [], categories: [], isTruncated: false });
  });

  /** @scenario "An erased author's verdict lists without a name" */
  it("lists an erased author as absent", async () => {
    const { service } = await build({ run_1: [cell()] });
    await rate(service, ANA);

    await service.forgetUser({ userId: ANA.id, erasedProjectIds: [] });
    const { entries } = await list(service);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.author).toBeNull();
  });

  describe("given an experiment of another project", () => {
    const foreign = { projectId: PROJECT, experimentId: "experiment_elsewhere" };

    /** @scenario "Feedback on another project's experiment is refused" */
    it("refuses to rate it, even when the caller's project holds such a cell", async () => {
      const { service, feedback, store } = await build();
      await store("run_1", [cell()], 1, foreign.experimentId);

      await expect(rate(service, ANA, foreign)).rejects.toBeInstanceOf(ExperimentNotFoundError);
      expect(feedback.findEvery()).toEqual([]);
    });

    /** @scenario "Feedback on another project's experiment is refused" */
    it("refuses to remove a verdict from it", async () => {
      const { service } = await build();

      await expect(service.remove({ ...foreign, id: "feedback_1" }, ANA)).rejects.toBeInstanceOf(
        ExperimentNotFoundError,
      );
    });

    /** @scenario "Feedback on another project's experiment is refused" */
    it("refuses to list its verdicts", async () => {
      const { service } = await build();

      await expect(service.list({ ...foreign, runId: "run_1" })).rejects.toBeInstanceOf(
        ExperimentNotFoundError,
      );
    });
  });
});
