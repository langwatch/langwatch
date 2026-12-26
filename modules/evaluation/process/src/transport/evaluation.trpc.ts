/**
 * The server half of `evaluations.*`: a permission and a handler per procedure.
 * Which evaluators this install carries, which credentials a project is missing,
 * and what a re-score reports onto the pipeline are all the application's.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { EvaluationApi, evaluationTrpc } from "@langwatch/evaluation-contract";

export const evaluationTrpcTransport: TrpcRouterDeclaration<EvaluationApi, typeof evaluationTrpc> =
  defineTrpcRouter(EvaluationApi, evaluationTrpc)
    .procedure("availableEvaluators")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.listEvaluators(input))

    .procedure("availableCustomEvaluators")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.listCustomEvaluators(input))

    .procedure("runEvaluation")
    .spends()
    .runsCode()
    .withPermission("evaluations:create")
    .handle(({ app, input, actor }) => app.runTraceEvaluation(input, { id: actor.id }))

    /**
     * Spends and may run the draft's code. `traces:view` on top: the test reads the project's
     * traces and their content as the member, through the member's own protections.
     */
    .procedure("testOnlineEvaluation")
    .spends()
    .runsCode()
    .withPermission(["evaluations:manage", "traces:view"])
    .handle(({ app, input, actor }) => app.testOnlineEvaluation(input, { id: actor.id }))

    /** A backtest reads a dataset's rows instead of traces, so `datasets:view` on top. */
    .procedure("backtestOnlineEvaluation")
    .spends()
    .runsCode()
    .withPermission(["evaluations:manage", "datasets:view"])
    .handle(({ app, input, actor }) =>
      app.backtestOnlineEvaluation({ input, by: { id: actor.id } }),
    )

    /**
     * `evaluations:manage` is what saving code asks, as the draft's code runs in the same sandbox.
     * `traces:view` on top: the files of the trace a row names are read as the member.
     */
    .procedure("testEvaluator")
    .spends()
    .runsCode()
    .withPermission(["evaluations:manage", "traces:view"])
    .handle(({ app, input, actor }) => app.testEvaluator({ input, by: { id: actor.id } }))

    // The test's own gate: the past traces are read as the member, through their protections.
    .procedure("backtestOnlineEvaluationOnTraces")
    .spends()
    .runsCode()
    .withPermission(["evaluations:manage", "traces:view"])
    .handle(({ app, input, actor }) =>
      app.backtestOnlineEvaluationOnTraces({ input, by: { id: actor.id } }),
    )

    /** Reads the traces or the dataset it judges as the member, so both views on top. */
    .procedure("startOnlineEvaluationBacktestRun")
    .spends()
    .runsCode()
    .withPermission(["evaluations:manage", "traces:view", "datasets:view"])
    .handle(({ app, input, actor }) =>
      app.startOnlineEvaluationBacktestRun({ input, by: { id: actor.id } }),
    )

    .procedure("stopOnlineEvaluationBacktestRun")
    .withPermission("evaluations:manage")
    .handle(({ app, input }) => app.stopOnlineEvaluationBacktestRun(input))

    /** Counts and the run's cost, never a row's content: the results' own gate. */
    .procedure("getOnlineEvaluationBacktestRun")
    .withPermission("evaluations:view")
    .handle(({ app, input, actor }) =>
      app.getOnlineEvaluationBacktestRun({ input, by: { id: actor.id } }),
    )

    /** Verdicts, and a dataset row's own text, so `datasets:view` on top. */
    .procedure("listOnlineEvaluationBacktestRunRows")
    .withPermission(["evaluations:view", "datasets:view"])
    .handle(({ app, input, actor }) =>
      app.listOnlineEvaluationBacktestRunRows({ input, by: { id: actor.id } }),
    )

    // The test's own gate: the preview reads the same traces and content as the member.
    .procedure("previewOnlineEvaluationTest")
    .withPermission(["evaluations:manage", "traces:view"])
    .handle(({ app, input, actor }) =>
      app.previewOnlineEvaluationTest({ input, by: { id: actor.id } }),
    )

    .procedure("warmupLambda")
    .runsCode()
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.warmupEvaluators(input))

    /**
     * `evaluations:view` for the monitors, and `analytics:view` on top because
     * the trend is the analytics page's own comparison window.
     */
    .procedure("getMonitorPerformanceForProject")
    .withPermission(["evaluations:view", "analytics:view"])
    .handle(({ app, input }) =>
      app.findMonitorPerformance({
        projectId: input.projectId,
        ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
      }),
    )

    // `traces:view`, as on `traces.getEvaluationInputs`: the path moved, not the gate.
    .procedure("getEvaluationInputs")
    .withPermission("traces:view")
    .handle(({ app, input, actor, authorization }) =>
      app.findInputs({
        projectId: input.projectId,
        evaluationId: input.evaluationId,
        ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
        authorization,
        userId: actor.id,
      }),
    )

    /**
     * `traces:view` beside `evaluations:view`: the estimate counts the project's traces as the
     * viewer, so a WHERE on content the viewer may not read is refused, not counted.
     */
    .procedure("estimateOnlineEvaluationCost")
    .withPermission(["evaluations:view", "traces:view"])
    .handle(({ app, input, actor }) => app.estimateOnlineEvaluationCost(input, { id: actor.id }))

    /**
     * Counts, rates and cost only, never a trace's content, so `evaluations:view` is the gate.
     * Cost is the caller's to see only with `cost:view`; without it every cost reads null.
     */
    .procedure("listOnlineEvaluationSummaries")
    .withPermission("evaluations:view")
    .handle(({ app, input, actor }) => app.listOnlineEvaluationSummaries(input, { id: actor.id }))

    .procedure("getOnlineEvaluationResults")
    .withPermission("evaluations:view")
    .handle(({ app, input, actor }) => app.getOnlineEvaluationResults(input, { id: actor.id }))

    /** Statuses and verdicts; details only for a caller who may read captured content. */
    .procedure("listOnlineEvaluationLatestResults")
    .withPermission("evaluations:view")
    .handle(({ app, input, actor }) =>
      app.listOnlineEvaluationLatestResults(input, { id: actor.id }),
    )

    /** Counts and statuses of each window, never a trace's content. */
    .procedure("listOnlineEvaluationBatches")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.listOnlineEvaluationBatches(input))

    /** Counts and progress; its amounts read null without `cost:view`. */
    .procedure("getOnlineEvaluationBackfill")
    .withPermission("evaluations:view")
    .handle(({ app, input, actor }) => app.getOnlineEvaluationBackfill(input, { id: actor.id }))

    /** What a backfill would judge and cost; confirming it needs the figure, so `cost:view`. */
    .procedure("previewOnlineEvaluationBackfill")
    .withPermission(["evaluations:manage", "traces:view", "cost:view"])
    .handle(({ app, input, actor }) => app.previewOnlineEvaluationBackfill(input, { id: actor.id }))

    .procedure("startOnlineEvaluationBackfill")
    .spends()
    .withPermission(["evaluations:manage", "traces:view", "cost:view"])
    .handle(({ app, input, actor }) => app.startOnlineEvaluationBackfill(input, { id: actor.id }))

    .procedure("stopOnlineEvaluationBackfill")
    .withPermission("evaluations:manage")
    .handle(({ app, input, actor }) => app.stopOnlineEvaluationBackfill(input, { id: actor.id }))

    /** Topic names, counts and pass shares, never a trace's content. */
    .procedure("listOnlineEvaluationTopics")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.listOnlineEvaluationTopics(input))
    .build();
