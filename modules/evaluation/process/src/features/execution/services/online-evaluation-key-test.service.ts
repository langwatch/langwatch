import {
  type EvaluatorRestTestInput,
  type EvaluatorRestTestResult,
  OnlineEvaluationBacktestTopicsUnsupportedError,
  type OnlineEvaluationKeyRequest,
  type OnlineEvaluationRestBacktestInput,
  type OnlineEvaluationRestBacktestResult,
  type OnlineEvaluationRestDatasetBacktestInput,
  type OnlineEvaluationRestDatasetBacktestResult,
  type OnlineEvaluationRestPreview,
  type OnlineEvaluationRestPreviewInput,
  type OnlineEvaluationRestSpending,
  type OnlineEvaluationRestTestInput,
  type OnlineEvaluationRestTestResult,
  type OnlineEvaluationTestInput,
  type OnlineEvaluationTestSpendingRequest,
  type OnlineEvaluationTestStart,
  OnlineEvaluationTestUnavailableError,
} from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { canReadEvaluationContent } from "@langwatch/trace-contract";

import { DRAFT_TOPIC_TEST_TRACES } from "../../../rules/evaluation-draft-test.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { OnlineEvaluationReaderService } from "../../../services/online-evaluation-reader.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type {
  OnlineEvaluationKey,
  OnlineEvaluationKeyRunnerService,
  OnlineEvaluationKeyRuns,
} from "./online-evaluation-key-runner.service.ts";
import { OnlineEvaluationSpendingGate } from "./online-evaluation-spending-gate.service.ts";
import type {
  OnlineEvaluationTestAllowance,
  OnlineEvaluationTestLimit,
  OnlineEvaluationTestSpendingService,
} from "./online-evaluation-test-spending.service.ts";
import type {
  OnlineEvaluationTestJudge,
  OnlineEvaluationTestScope,
  OnlineEvaluationTestSubject,
  OnlineEvaluationTestSubjectService,
} from "./online-evaluation-test-subject.service.ts";

type Draft = OnlineEvaluationTestInput["draft"];

/** Rows of a dataset, or typed ones, hold the variables, so this query is never read. */
const UNREAD_SCOPE = { level: "trace", query: "SELECT TraceId FROM traces" } as const;

type OnlineEvaluationKeyTestDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  readers: Pick<OnlineEvaluationReaderService, "protectionsOf">;
  subjects: OnlineEvaluationTestSubjectService;
  spending: OnlineEvaluationTestSpendingService;
  runner: OnlineEvaluationKeyRunnerService;
}>;

type RunInput = OnlineEvaluationTestSpendingRequest["input"];
type RunAction = OnlineEvaluationTestSpendingRequest["action"];

/** What a run was asked to judge, with what, and on which traces. */
type AskedRun = Readonly<{
  input: RunInput;
  saved: MonitorWithEvaluator | undefined;
  scope: OnlineEvaluationTestScope;
  judge: OnlineEvaluationTestJudge;
}>;

/** What a paid run needs before its first read: the draft, its allowance and the bound runs. */
type PaidRun = Readonly<{
  draft: Draft;
  allowance: OnlineEvaluationTestAllowance;
  runs: OnlineEvaluationKeyRuns;
}>;

/**
 * Previews, tests and backtests an online evaluation for an API key, on the page's own services.
 * A run that can cost money names its limit, and the answer says what it cost. Nothing is stored
 * as an evaluation result; each priced call is an EVALUATION_TEST cost row.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
export class OnlineEvaluationKeyTestService {
  static create(deps: OnlineEvaluationKeyTestDeps): OnlineEvaluationKeyTestService {
    return new OnlineEvaluationKeyTestService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationKeyTestDeps) {}

  async preview({
    projectId,
    input: { limit, window, ...subject },
    by,
    signal,
  }: OnlineEvaluationKeyRequest<OnlineEvaluationRestPreviewInput>): Promise<OnlineEvaluationRestPreview> {
    const { subjects } = this.deps;
    await this.assertOn(projectId);
    const [saved] = await subjects.findSaved({ projectId, subject });
    const { mappings, ...scope } = subjects.scopeOf({ subject, saved });
    const judge = namesJudge(subject)
      ? await subjects.judgeOf({ projectId, subject, saved })
      : undefined;
    const gate = OnlineEvaluationSpendingGate.create({
      limitUsd: null,
      costPerCallUsd: null,
      isCostReadable: true,
      closed: signal,
    });
    const { tests, by: reader } = this.deps.runner.runsFor({ projectId, by, gate });
    const preview = await tests.preview({
      input: {
        projectId,
        ...scope,
        limit,
        ...windowOf({ window, level: scope.level }),
        ...(judge === undefined || mappings === undefined
          ? {}
          : {
              mapped: {
                evaluatorType: judge.resolved.evaluatorType,
                mappings,
                settings: judge.settings ?? {},
              },
            }),
      },
      by: reader,
    });
    return { ...preview, ...(await this.hiddenFrom({ projectId, by })) };
  }

  async test(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestTestInput>,
  ): Promise<OnlineEvaluationRestTestResult> {
    const { projectId, by } = request;
    const { limit, window, traceIds, conversationIds } = request.input;
    const { draft, allowance, runs } = await this.open({ request, action: "test" });
    const result = await runs.tests.test({
      input: {
        projectId,
        draft,
        limit,
        ...windowOf({ window, level: draft.level }),
        ...(traceIds === undefined ? {} : { traceIds }),
        ...(conversationIds === undefined ? {} : { conversationIds }),
      },
      by: runs.by,
    });
    return { ...result, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  async backtest(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestBacktestInput>,
  ): Promise<OnlineEvaluationRestBacktestResult> {
    const { projectId, by } = request;
    const { limit, window = { days: 7 }, traceIds, conversationIds, monitorId } = request.input;
    const { draft, allowance, runs } = await this.open({ request, action: "backtest" });
    const result = await runs.traceBacktests.backtest({
      input: {
        projectId,
        draft,
        limit,
        window,
        monitorId: monitorId ?? null,
        ...(traceIds === undefined ? {} : { traceIds }),
        ...(conversationIds === undefined ? {} : { conversationIds }),
      },
      by: runs.by,
    });
    return { ...result, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  async backtestOnDataset(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestDatasetBacktestInput>,
  ): Promise<OnlineEvaluationRestDatasetBacktestResult> {
    const { projectId, by } = request;
    const { datasetId, columns, expectedColumn, limit } = request.input;
    const { draft, allowance, runs } = await this.open({ request, action: "backtest" });
    const result = await runs.datasetBacktests.backtest({
      input: { projectId, draft, datasetId, columns, expectedColumn, limit },
      by: runs.by,
    });
    return { ...result, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  /** An evaluator on rows the caller typed, saved or described in the request. */
  async testEvaluator(
    request: OnlineEvaluationKeyRequest<EvaluatorRestTestInput>,
  ): Promise<EvaluatorRestTestResult> {
    const { projectId, by } = request;
    const { draft, allowance, runs } = await this.open({ request, action: "test" });
    const { level: _level, query: _query, mappings: _mappings, schedule: _none, ...judge } = draft;
    const result = await runs.datasetBacktests.testRows({
      input: {
        projectId,
        draft: judge,
        rows: request.input.rows.map(({ id, expected, ...row }, index) => ({
          ...row,
          id: id ?? String(index + 1),
          expected: expected ?? null,
        })),
      },
      by: runs.by,
    });
    return { ...result, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  /** What a paid run would start, refused as the run would be. */
  async startOf({
    projectId,
    action,
    input,
  }: OnlineEvaluationTestSpendingRequest): Promise<OnlineEvaluationTestStart> {
    const asked = await this.read({ projectId, action, input });
    const { saved, judge } = asked;
    const { limitUsd } = input;
    const limit = await this.deps.spending.limitOf({
      projectId,
      monitorId: saved?.id,
      judge,
      limitUsd,
    });
    return startOf({ asked, limit });
  }

  /** What the request names, read in the order its refusals are answered. */
  private async read({
    projectId,
    action,
    input,
  }: OnlineEvaluationTestSpendingRequest): Promise<AskedRun> {
    const { subjects } = this.deps;
    await this.assertOn(projectId);
    const subject: OnlineEvaluationTestSubject = input;
    const [saved] = await subjects.findSaved({ projectId, subject });
    const scope = readsTraces(input) ? subjects.scopeOf({ subject, saved }) : UNREAD_SCOPE;
    const judge = await subjects.judgeOf({ projectId, subject, saved });
    // Only a test groups a window into topics, so a yes to any other run would buy a refusal.
    const cannotGroup = !readsTraces(input) || (action === "backtest" && scope.level === "batch");
    if (cannotGroup && isTopicClusteringEngine(judge.engine)) {
      throw new OnlineEvaluationBacktestTopicsUnsupportedError();
    }
    return { input, saved, scope, judge };
  }

  /** Everything that can refuse a paid run, asked before any trace or row is read. */
  private async open({
    request: { projectId, input, by, signal, onStart },
    action,
  }: {
    request: OnlineEvaluationKeyRequest<RunInput>;
    action: RunAction;
  }): Promise<PaidRun> {
    const { spending, runner } = this.deps;
    const asked = await this.read({ projectId, action, input });
    const { saved, scope, judge } = asked;
    const { limitUsd } = input;
    const allowance = await spending.allow({
      projectId,
      monitorId: saved?.id,
      judge,
      limitUsd,
      scope: readsTraces(input) ? scope : undefined,
      by,
      closed: signal,
    });
    onStart?.(startOf({ asked, limit: allowance.limit }));
    return {
      draft: draftOf({ scope, judge }),
      allowance,
      runs: runner.runsFor({ projectId, by, gate: allowance.gate }),
    };
  }

  private async spendingOf({
    projectId,
    by,
    allowance: { gate, limit },
  }: {
    projectId: string;
    by: OnlineEvaluationKey;
    allowance: OnlineEvaluationTestAllowance;
  }): Promise<OnlineEvaluationRestSpending> {
    const limitUsd = limit.isPaid ? limit.limitUsd : null;
    return { limitUsd, ...gate.totals(), ...(await this.hiddenFrom({ projectId, by })) };
  }

  private async hiddenFrom(reader: {
    projectId: string;
    by: OnlineEvaluationKey;
  }): Promise<{ contentHidden?: true }> {
    const protections = await this.deps.readers.protectionsOf(reader);
    return canReadEvaluationContent(protections) ? {} : { contentHidden: true };
  }

  private async assertOn(projectId: string): Promise<void> {
    if (!(await this.deps.flag.isOn(projectId))) throw new OnlineEvaluationTestUnavailableError();
  }
}

function namesJudge({ monitorId, evaluatorId, evaluator }: OnlineEvaluationTestSubject): boolean {
  return monitorId !== undefined || evaluatorId !== undefined || evaluator !== undefined;
}

/** The window asked for, else the newest of the last 7 days; a batch reads its own latest one. */
function windowOf({
  window,
  level,
}: {
  window: OnlineEvaluationRestTestInput["window"];
  level: Draft["level"];
}): Pick<OnlineEvaluationRestTestInput, "window"> {
  if (window !== undefined) return { window };
  return level === "batch" ? {} : { window: { days: 7 } };
}

/** Whether the run reads the traces of a query; rows of a dataset, or typed ones, need none. */
function readsTraces(
  input: RunInput,
): input is OnlineEvaluationRestTestInput | OnlineEvaluationRestBacktestInput {
  return !("datasetId" in input || "rows" in input);
}

/** What the run starts: its card's words, and all that decides what it judges and with what. */
function startOf({
  asked: { input, saved, scope, judge },
  limit,
}: {
  asked: AskedRun;
  limit: OnlineEvaluationTestLimit;
}): OnlineEvaluationTestStart {
  if (!limit.isPaid) return limit;
  const { resolved, engine, settings, workflowId, workflowVersionId } = judge;
  const { evaluatorType, evaluatorVersion } = resolved;
  return {
    ...limit,
    ...(saved === undefined
      ? { subject: "evaluator", name: judge.name }
      : { subject: "online evaluation", name: saved.name }),
    most: mostJudged({ input, judge }),
    runsOn: {
      ...(readsTraces(input) ? { scope } : {}),
      judge: { evaluatorType, evaluatorVersion, engine, settings, workflowId, workflowVersionId },
    },
  };
}

/** The most a run judges, in words. Traces picked by id are all judged, whatever the limit. */
function mostJudged({
  input,
  judge,
}: {
  input: RunInput;
  judge: OnlineEvaluationTestJudge;
}): string {
  if ("rows" in input) return counted({ count: input.rows.length, noun: "row" });
  if ("datasetId" in input) return counted({ count: input.limit, noun: "dataset row" });
  if (isTopicClusteringEngine(judge.engine)) {
    return counted({ count: DRAFT_TOPIC_TEST_TRACES, noun: "trace" });
  }
  const picked = input.traceIds;
  return counted({
    count: picked === undefined ? input.limit : new Set(picked).size,
    noun: "trace",
  });
}

function counted({ count, noun }: { count: number; noun: string }): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The scope and the judge as the draft the page's services run. */
function draftOf({
  scope,
  judge,
}: {
  scope: OnlineEvaluationTestScope;
  judge: OnlineEvaluationTestJudge;
}): Draft {
  const { evaluatorType, evaluatorVersion } = judge.resolved;
  return {
    ...scope,
    evaluatorType,
    settings: judge.settings ?? {},
    engine: judge.engine,
    workflowId: judge.workflowId,
    ...(judge.evaluatorId === null ? {} : { evaluatorId: judge.evaluatorId }),
    evaluatorVersion,
  };
}
