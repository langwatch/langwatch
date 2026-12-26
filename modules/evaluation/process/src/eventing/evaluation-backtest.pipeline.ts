/**
 * evaluation_backtest: a backtest of over 100 rows, judged by the worker a page at a time and
 * folded into its run row (ADR-284).
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import {
  type CommandEnvelope,
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type RetentionPolicyResolver,
  type StateProjectionStore,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { EvaluationModule } from "../app/evaluation.app.ts";
import type { EvaluationBacktestRunState } from "../rules/evaluation-backtest-run.rules.ts";
import { evaluationBacktestRunProjection } from "./evaluation-backtest-run.projection.ts";
import {
  RecordEvaluationBacktestFinishedCommand,
  RecordEvaluationBacktestPageCommand,
  RequestEvaluationBacktestStopCommand,
  StartEvaluationBacktestCommand,
} from "./evaluation-backtest.commands.ts";
import {
  EVALUATION_BACKTEST_AGGREGATE_TYPE,
  EVALUATION_BACKTEST_PIPELINE_NAME,
  type EvaluationBacktestEvent,
  type EvaluationBacktestFinished,
  evaluationBacktestFinishedEventSchema,
  type EvaluationBacktestPageJudged,
  evaluationBacktestPageJudgedEventSchema,
  type EvaluationBacktestStarted,
  evaluationBacktestStartedEventSchema,
  type EvaluationBacktestStopRequested,
  evaluationBacktestStopRequestedEventSchema,
} from "./evaluation-backtest.events.ts";
import {
  BACKTEST_MAX_ATTEMPTS,
  type BacktestIntentDeps,
  finishBacktest,
  judgeBacktestPage,
} from "./evaluation-backtest.intent.ts";
import {
  BACKTEST_PROCESS_INITIAL_STATE,
  backtestEventViewOf,
  backtestEventViewSchema,
  backtestProcessStateSchema,
  backtestWake,
  EVALUATION_BACKTEST_PROCESS_NAME,
  finishBacktestSchema,
  judgeBacktestPageSchema,
  onBacktestFinished,
  onBacktestPageJudged,
  onBacktestStarted,
  onBacktestStopRequested,
} from "./evaluation-backtest.process.ts";

/** Runs judged at once by one worker, each on one page. */
const RUNS_AT_ONCE = 4;
/** Far longer than a page's own deadline, so no second worker takes a page being judged. */
const PAGE_LEASE_MS = 10 * 60 * 1000;

export type EvaluationBacktestPipeline = StaticPipelineDefinition<
  EvaluationBacktestEvent,
  Record<string, Projection>,
  | { name: "startBacktest"; payload: EvaluationBacktestStarted & CommandEnvelope }
  | { name: "recordBacktestPage"; payload: EvaluationBacktestPageJudged & CommandEnvelope }
  | { name: "requestBacktestStop"; payload: EvaluationBacktestStopRequested & CommandEnvelope }
  | { name: "recordBacktestFinished"; payload: EvaluationBacktestFinished & CommandEnvelope }
>;

export function buildEvaluationBacktestPipeline({
  runs,
  retention,
  ...dispatch
}: BacktestIntentDeps & {
  runs: StateProjectionStore<EvaluationBacktestRunState>;
  /** The days the run's events and row are kept: the project's own for its traces. */
  retention: RetentionPolicyResolver;
}): EvaluationBacktestPipeline {
  return definePipeline({
    name: EVALUATION_BACKTEST_PIPELINE_NAME,
    aggregate: defineAggregate({ type: EVALUATION_BACKTEST_AGGREGATE_TYPE }),
  })
    .withEvents([
      evaluationBacktestStartedEventSchema,
      evaluationBacktestPageJudgedEventSchema,
      evaluationBacktestStopRequestedEventSchema,
      evaluationBacktestFinishedEventSchema,
    ])
    .withPostgresProjection(evaluationBacktestRunProjection({ store: runs }))
    .withCommand("startBacktest", StartEvaluationBacktestCommand)
    .withCommand("recordBacktestPage", RecordEvaluationBacktestPageCommand)
    .withCommand("requestBacktestStop", RequestEvaluationBacktestStopCommand)
    .withCommand("recordBacktestFinished", RecordEvaluationBacktestFinishedCommand)
    .withProcessManager(EVALUATION_BACKTEST_PROCESS_NAME, (pm) =>
      pm
        .state(backtestProcessStateSchema, BACKTEST_PROCESS_INITIAL_STATE)
        .intent("judgePage", judgeBacktestPageSchema, judgeBacktestPage(dispatch))
        .intent("finish", finishBacktestSchema, finishBacktest(dispatch))
        .toPayload(backtestEventViewSchema, backtestEventViewOf)
        .on(evaluationBacktestStartedEventSchema, onBacktestStarted)
        .on(evaluationBacktestPageJudgedEventSchema, onBacktestPageJudged)
        .on(evaluationBacktestStopRequestedEventSchema, onBacktestStopRequested)
        .on(evaluationBacktestFinishedEventSchema, onBacktestFinished)
        .onWake(backtestWake)
        .outbox({
          maxAttempts: BACKTEST_MAX_ATTEMPTS,
          leaseDurationMs: PAGE_LEASE_MS,
          concurrency: RUNS_AT_ONCE,
          batchSize: RUNS_AT_ONCE,
        }),
    )
    .withRetention(retention)
    .build();
}

export const evaluationBacktestEventing = defineEventingModule({
  pipeline: EVALUATION_BACKTEST_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, EvaluationModule>) => app.backtestPipeline(),
  connect: ({ app, commands }) => app.connectBacktestCommands(commands),
});
