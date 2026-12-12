/**
 * @see specs/experiment-result-feedback.feature
 */
import {
  ExperimentResultChangedError,
  ExperimentResultFeedbackNotFoundError,
  ExperimentResultNotStoredError,
} from "@langwatch/experiment-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import {
  getResultKey,
  type StoredResultCell,
} from "../../rules/experiment-result-feedback-key.rules.ts";
import { ExperimentResultFeedbackService } from "../experiment-result-feedback.service.ts";

const PROJECT = "project_1";
const EXPERIMENT = "experiment_1";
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

/** Runs by id, each holding the cells it stored; every read is counted. */
function build(initial: Record<string, StoredResultCell[]> = {}) {
  const stored = new Map(Object.entries(initial));
  const findStoredCells = vi.fn(
    async (input: { runId: string; rowIndices: readonly number[]; traceIds: readonly string[] }) =>
      (stored.get(input.runId) ?? []).filter(
        (item) =>
          input.rowIndices.includes(item.rowIndex) ||
          (item.traceId !== null && input.traceIds.includes(item.traceId)),
      ),
  );
  const foreign = new Map<string, StoredResultCell[]>();
  const findCellOfTrace = vi.fn(
    async (input: {
      tenantId: string;
      experimentId: string;
      traceId: string;
      targetId: string;
      rowIndex: number;
    }) => {
      // Runs of any other experiment answer too, so a service asking the wrong one finds a cell.
      const runs = input.experimentId === EXPERIMENT ? stored : foreign;
      for (const [runId, cells] of runs) {
        const matching = cells.filter(
          (item) => item.traceId === input.traceId && item.targetId === input.targetId,
        );
        const found = matching.find((item) => item.rowIndex === input.rowIndex) ?? matching[0];
        if (found) {
          return {
            runId,
            cell: found,
            distinctRows: new Set(matching.map((item) => item.rowIndex)).size,
          };
        }
      }
      return null;
    },
  );
  const feedback = MemoryExperimentResultFeedbackRepository.create();
  let next = 0;
  const service = ExperimentResultFeedbackService.create({
    feedback,
    runs: { findStoredCells, findCellOfTrace },
    experiments: { getById: async () => ({}) as never },
    people: {
      namesOf: async (ids) =>
        ids.filter((id) => id !== "user_gone").map((id) => ({ id, name: `Name of ${id}` })),
    },
    newId: () => `feedback_${++next}`,
  });
  return { service, feedback, findStoredCells, findCellOfTrace, stored, foreign };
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

const list = (service: ExperimentResultFeedbackService, runId = "run_1") =>
  service.list({ projectId: PROJECT, experimentId: EXPERIMENT, runId });

describe("ExperimentResultFeedbackService", () => {
  /** @scenario "A person gives a thumb and a comment on a stored output" */
  it("stores a thumb with a trimmed comment and lists it with its author", async () => {
    const { service } = build({ run_1: [cell()] });

    const saved = await rate(service, ANA, { comment: "  Too curt  " });
    const { entries } = await list(service);

    expect(saved).toMatchObject({ verdict: "down", comment: "Too curt", isStoredInRun: true });
    expect(entries).toEqual([saved]);
    expect(entries[0]?.author).toEqual({ id: ANA.id, name: "Name of user_ana" });
  });

  /** @scenario "Setting again changes the same verdict and keeps one per person" */
  it("keeps one verdict per person and the first id", async () => {
    const { service, feedback } = build({ run_1: [cell()] });

    const first = await rate(service, ANA, { comment: "meh" });
    const second = await rate(service, ANA, { verdict: "up", comment: "  " });

    expect(feedback.findEvery()).toHaveLength(1);
    expect(second).toMatchObject({ id: first.id, verdict: "up", comment: null });
  });

  /** @scenario "A rating sent without a comment keeps the saved comment" */
  it("keeps the saved comment when none is sent and clears it on an empty one", async () => {
    const { service } = build({ run_1: [cell()] });
    await rate(service, ANA, { comment: "Too curt" });

    const kept = await rate(service, ANA, { verdict: "up" });
    const cleared = await rate(service, ANA, { verdict: "up", comment: "" });

    expect(kept.comment).toBe("Too curt");
    expect(cleared.comment).toBeNull();
  });

  /** @scenario "Two people rate the same output and both verdicts show" */
  it("lists both people's verdicts", async () => {
    const { service } = build({ run_1: [cell()] });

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
    const { service, feedback } = build({ run_1: [cell()] });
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
    const { service } = build({ run_1: [] });

    const refusal = await rate(service, ANA).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ExperimentResultNotStoredError);
    expect((refusal as ExperimentResultNotStoredError).retryable).toBe(true);
  });

  /** @scenario "An output stored by another run of the experiment is rated in that run" */
  it("rates a traced output stored by another run and keeps that run's id", async () => {
    const { service, feedback } = build({ run_1: [], run_0: [cell()] });

    const saved = await rate(service, ANA);

    expect(saved).toMatchObject({ runId: "run_0", traceId: "trace_1" });
    expect(feedback.findEvery()).toHaveLength(1);
  });

  /** @scenario "A shared trace on several rows is never guessed across runs" */
  it("refuses to guess a row when the trace is shared and the run lacks the cell", async () => {
    const { service, feedback } = build({
      run_1: [],
      run_0: [cell({ rowIndex: 1 }), cell({ rowIndex: 2 })],
    });

    await expect(rate(service, ANA)).rejects.toBeInstanceOf(ExperimentResultChangedError);
    expect(feedback.findEvery()).toHaveLength(0);
  });

  it("takes the asked row when a shared trace is found in another run", async () => {
    const { service } = build({
      run_1: [],
      run_0: [cell({ rowIndex: 1 }), cell({ rowIndex: 0 })],
    });

    const saved = await rate(service, ANA);

    expect(saved).toMatchObject({ runId: "run_0", rowIndex: 0 });
  });

  /** @scenario "A trace of another experiment is still refused" */
  it("refuses a trace that only another experiment stored", async () => {
    const { service, foreign, findCellOfTrace } = build({ run_1: [] });
    foreign.set("run_9", [cell()]);

    await expect(rate(service, ANA)).rejects.toBeInstanceOf(ExperimentResultNotStoredError);
    expect(findCellOfTrace).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: PROJECT, experimentId: EXPERIMENT }),
    );
  });

  /** @scenario "A traceless rating of a cell that now has a trace is refused as changed" */
  it("refuses a traceless rating of a traced cell", async () => {
    const { service } = build({ run_1: [cell()] });

    await expect(rate(service, ANA, { traceId: null })).rejects.toBeInstanceOf(
      ExperimentResultChangedError,
    );
  });

  /** @scenario "The server stores the row and trace it read, not the ones it was told" */
  it("stores the stored row of a traced cell", async () => {
    const { service } = build({ run_1: [cell({ rowIndex: 3 })] });

    const saved = await rate(service, ANA, { rowIndex: 0 });

    expect(saved.rowIndex).toBe(3);
  });

  /** @scenario "A rerun of the cell hides its old verdict" */
  it("hides a verdict once the cell stores another output", async () => {
    const { service, stored } = build({ run_1: [cell()] });
    await rate(service, ANA);

    stored.set("run_2", [cell({ traceId: "trace_2", predicted: { output: "new" } })]);

    const rerun = await list(service, "run_2");
    expect(rerun.entries.filter((entry) => entry.isStoredInRun)).toEqual([]);
    expect((await list(service, "run_1")).entries).toHaveLength(1);
  });

  /** @scenario "Rerunning another cell or only an evaluator keeps the verdict" */
  it("lists the verdict for a run that carried the output over", async () => {
    const { service, stored } = build({ run_1: [cell()] });
    await rate(service, ANA);

    stored.set("run_2", [cell()]);

    expect((await list(service, "run_2")).entries).toHaveLength(1);
  });

  /** @scenario "A repeated run keeps one verdict per repetition" */
  it("does not share a verdict between two rows with the same text", async () => {
    const twins = [cell({ rowIndex: 0, traceId: null }), cell({ rowIndex: 1, traceId: null })];
    const { service } = build({ run_1: twins });

    await rate(service, ANA, { rowIndex: 0, traceId: null });
    const { entries } = await list(service);

    expect(entries.map((entry) => entry.rowIndex)).toEqual([0]);
    expect(getResultKey(twins[0] as StoredResultCell)).not.toBe(
      getResultKey(twins[1] as StoredResultCell),
    );
  });

  /** @scenario "A traced verdict stays listed while its cell is still being stored" */
  it("lists a traced verdict as not yet stored while the run lags", async () => {
    const { service, stored } = build({ run_1: [cell()] });
    await rate(service, ANA);

    stored.set("run_2", []);
    const { entries } = await list(service, "run_2");

    expect(entries).toHaveLength(1);
    expect(entries[0]?.isStoredInRun).toBe(false);
  });

  /** @scenario "An untraced verdict whose cell is not stored is not listed" */
  it("drops a traceless verdict whose cell is not stored", async () => {
    const { service, stored } = build({ run_1: [cell({ traceId: null })] });
    await rate(service, ANA, { traceId: null });

    stored.set("run_2", []);

    expect((await list(service, "run_2")).entries).toEqual([]);
  });

  /** @scenario "With no feedback the run is not read at all" */
  it("does not read the run when nobody rated anything", async () => {
    const { service, findStoredCells } = build({ run_1: [cell()] });

    expect(await list(service)).toEqual({ entries: [], isTruncated: false });
    expect(findStoredCells).not.toHaveBeenCalled();
  });

  /** @scenario "An erased author's verdict lists without a name" */
  it("lists an erased author as absent", async () => {
    const { service, feedback } = build({ run_1: [cell()] });
    await rate(service, ANA);

    feedback.eraseAuthor(ANA.id);
    const { entries } = await list(service);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.author).toBeNull();
  });
});
