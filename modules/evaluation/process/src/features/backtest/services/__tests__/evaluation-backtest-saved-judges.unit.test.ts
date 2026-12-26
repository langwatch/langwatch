/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import { onlineEvaluationTestInputSchema } from "@langwatch/evaluation-contract";
import type { EvaluatorCreateInput } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

// What the editor sends for each judge kind; editor-drafts-copy.unit.test.ts keeps it current.
import EDITOR_DRAFTS from "../../../../__tests__/fixtures/editor-drafts.generated.json" with { type: "json" };
import { storedBacktestOf } from "../../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import {
  MemoryEvaluationBacktestRowRepository,
  MemoryEvaluationBacktestRunRepository,
} from "../../../../repositories/memory/memory.evaluation-backtest-run.repository.ts";
import { EvaluationBacktestReadService } from "../evaluation-backtest-read.service.ts";

const PROJECT_ID = "proj-1";
const AUTHOR = { id: "user-1" };
const NOW = Date.UTC(2026, 11, 24, 12);
const EVALUATOR_ID = "evaluator-saved";

type EditorDraft = (typeof EDITOR_DRAFTS)[number];

const draftOf = ({ draft }: EditorDraft) =>
  onlineEvaluationTestInputSchema.shape.draft.parse(draft);

/** The evaluation as the save leaves it, its evaluator written by the evaluator module. */
async function saved({ kind, draft, evaluator }: EditorDraft): Promise<MonitorWithEvaluator> {
  const evaluators = evaluatorOverMemory({ enabledFlags: ["release_online_evaluations_editor"] });
  const { type, ...write } = evaluator;
  await evaluators.create({
    ...write,
    type: type as EvaluatorCreateInput["type"],
    id: EVALUATOR_ID,
    projectId: PROJECT_ID,
    name: kind,
  } as EvaluatorCreateInput);
  const checkTypes: Record<string, string> = {
    code: `code/${EVALUATOR_ID}`,
    workflow: "workflow",
  };
  return {
    level: draft.level,
    query: draft.query.trim(),
    checkType: checkTypes[type] ?? draft.evaluatorType,
    parameters: {},
    createdById: AUTHOR.id,
    createdAt: new Date(NOW - 60_000),
    evaluator: await evaluators.getById({ id: EVALUATOR_ID, projectId: PROJECT_ID }),
  } as MonitorWithEvaluator;
}

/** The run the saved evaluation finds, after a run on `ran` that started before the save. */
async function foundAfterSave({ ran, save }: { ran: EditorDraft; save: EditorDraft }) {
  const runs = MemoryEvaluationBacktestRunRepository.create();
  await runs.upsert({
    projectId: PROJECT_ID,
    run: storedBacktestOf({
      state: {
        monitorId: null,
        userId: AUTHOR.id,
        startedAt: NOW - 5 * 60_000,
        definition: {
          draft: draftOf(ran),
          source: { kind: "dataset", datasetId: "dataset-1", columns: {}, expectedColumn: null },
        },
      },
      updatedAt: NOW - 60_000,
    }),
  });
  const monitor = await saved(save);
  const service = EvaluationBacktestReadService.create({
    runs,
    rows: MemoryEvaluationBacktestRowRepository.create({ isRemoved: () => false }),
    commands: { requestStop: async () => {} },
    traces: createApiFixture<TraceApi>({
      resolveViewerProtections: async () => ({ canSeeCosts: true }) as never,
    }),
    monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
    now: () => NOW,
  });
  const input = { projectId: PROJECT_ID, monitorId: "monitor-1" };
  return (await service.getRun({ input, by: AUTHOR })).run;
}

describe("given a background backtest on a new evaluation that is then saved", () => {
  /** @scenario "A run on any kind of judge is found after its evaluation is saved" */
  it.each(EDITOR_DRAFTS)("finds the run of $kind", async (judge) => {
    expect(await foundAfterSave({ ran: judge, save: judge })).toMatchObject({
      backtestId: "backtest-1",
    });
  });

  /** @scenario "A run on any kind of judge is found after its evaluation is saved" */
  it("finds no run of any other judge kind", async () => {
    const onTraces = EDITOR_DRAFTS.filter(({ draft }) => draft.level === "trace");
    // A code judge saved as it is and one picked from the saved ones are the same program.
    const programs = new Set(onTraces.map(({ evaluator }) => JSON.stringify(evaluator)));
    const distinct = onTraces.filter(({ evaluator }) => programs.delete(JSON.stringify(evaluator)));
    const pairs = distinct.flatMap((ran) =>
      distinct.filter((save) => save !== ran).map((save) => ({ ran, save })),
    );
    const mistaken = [];
    for (const pair of pairs) {
      if (await foundAfterSave(pair)) mistaken.push(`${pair.ran.kind} as ${pair.save.kind}`);
    }

    expect(mistaken).toEqual([]);
  });
});
