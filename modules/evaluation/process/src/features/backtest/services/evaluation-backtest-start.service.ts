import type { DatasetApi } from "@langwatch/dataset-contract";
import {
  OnlineEvaluationBacktestColumnMissingError,
  OnlineEvaluationBacktestDatasetNotFoundError,
  OnlineEvaluationBacktestEmptyError,
  OnlineEvaluationBacktestTopicsUnsupportedError,
  type OnlineEvaluationBacktestRunStarted,
  type OnlineEvaluationBacktestRunStartInput,
  onlineEvaluationBacktestRunStartInputSchema,
  OnlineEvaluationTestUnavailableError,
} from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";

import type { EvaluationBacktestDefinition } from "../../../rules/evaluation-backtest-definition.rules.ts";
import { BACKTEST_PAGE_ROWS } from "../../../rules/evaluation-backtest-run.rules.ts";
import { backtestMissingColumnsOf } from "../../../rules/evaluation-backtest.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationDraftBudgetService } from "../../execution/services/evaluation-draft-budget.service.ts";
import type { EvaluationDraftTestService } from "../../execution/services/evaluation-draft-test.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationBacktestCommandsService } from "./evaluation-backtest-commands.service.ts";

const BACKTEST_ID_RESOURCE = "evalbacktest";

type StartInput = ReturnType<typeof onlineEvaluationBacktestRunStartInputSchema.parse>;
type SourceOf<Kind> = Extract<StartInput["source"], { kind: Kind }>;
type Picked = Readonly<{ source: EvaluationBacktestDefinition["source"]; total: number }>;

type EvaluationBacktestStartDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  datasets: Pick<DatasetApi, "findDatasetPage">;
  /** The draft's query read as the member, as a test's preview reads it. */
  tests: Pick<EvaluationDraftTestService, "preview">;
  budgets: Pick<EvaluationDraftBudgetService, "assertNotSpent">;
  commands: Pick<EvaluationBacktestCommandsService, "start">;
}>;

/**
 * Starts a background backtest (ADR-284): fixes what it judges, refuses what could not run or
 * has no budget left, and records the start. No evaluator is called here.
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
export class EvaluationBacktestStartService {
  static create(deps: EvaluationBacktestStartDeps): EvaluationBacktestStartService {
    return new EvaluationBacktestStartService(deps);
  }

  private constructor(private readonly deps: EvaluationBacktestStartDeps) {}

  async start({
    input: raw,
    by,
  }: {
    input: OnlineEvaluationBacktestRunStartInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestRunStarted> {
    const input = onlineEvaluationBacktestRunStartInputSchema.parse(raw);
    const { projectId, draft, monitorId, source } = input;
    if (!(await this.deps.flag.isOn(projectId))) throw new OnlineEvaluationTestUnavailableError();
    if (isTopicClusteringEngine(draft.engine)) {
      throw new OnlineEvaluationBacktestTopicsUnsupportedError();
    }
    const picked =
      source.kind === "dataset"
        ? await this.pickRows({ projectId, source })
        : await this.pickTraces({ projectId, draft, source, by });
    if (picked.total === 0) throw new OnlineEvaluationBacktestEmptyError();
    await this.deps.budgets.assertNotSpent({ projectId, draft });
    const backtestId = generate(BACKTEST_ID_RESOURCE).toString();
    await this.deps.commands.start({
      projectId,
      backtestId,
      definition: { draft, source: picked.source },
      monitorId,
      userId: by.id,
      total: picked.total,
      pages: Math.ceil(picked.total / BACKTEST_PAGE_ROWS),
    });
    return { backtestId, total: picked.total };
  }

  private async pickRows({
    projectId,
    source: { limit, datasetId, columns, expectedColumn },
  }: {
    projectId: string;
    source: SourceOf<"dataset">;
  }): Promise<Picked> {
    const page = await this.deps.datasets.findDatasetPage({
      projectId,
      slugOrId: datasetId,
      page: 1,
      limit: 1,
    });
    if (page === null) throw new OnlineEvaluationBacktestDatasetNotFoundError();
    const missing = backtestMissingColumnsOf({
      datasetColumns: page.columnTypes.map((column) => column.name),
      columns,
      expectedColumn,
    });
    if (missing.length > 0) throw new OnlineEvaluationBacktestColumnMissingError(missing);
    return {
      // The dataset's own id: the input may name it by a slug, which can change under the run.
      source: { kind: "dataset", datasetId: page.id, columns, expectedColumn },
      total: Math.min(limit, page.count),
    };
  }

  private async pickTraces({
    projectId,
    draft,
    source: { window: asked, limit },
    by,
  }: {
    projectId: string;
    draft: StartInput["draft"];
    source: SourceOf<"traces">;
    by: Readonly<{ id: string }>;
  }): Promise<Picked> {
    const { evaluatorType, mappings, settings, preconditions } = draft;
    const { window, traces } = await this.deps.tests.preview({
      input: {
        projectId,
        level: draft.level,
        query: draft.query,
        schedule: draft.schedule,
        ...(mappings === undefined ? {} : { mapped: { evaluatorType, mappings, settings } }),
        ...(preconditions === undefined ? {} : { preconditions }),
        limit,
        window: asked,
      },
      by,
    });
    const picks = traces.map(({ traceId, conversationId }) => ({
      traceId,
      ...(conversationId === undefined ? {} : { conversationId }),
    }));
    return { source: { kind: "traces", window, picks }, total: picks.length };
  }
}
