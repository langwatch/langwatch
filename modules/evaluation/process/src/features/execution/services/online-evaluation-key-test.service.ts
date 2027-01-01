import {
  type EvaluatorRestTestInput,
  type EvaluatorRestTestResult,
  OnlineEvaluationTestTopicsUnsupportedError,
  type OnlineEvaluationKeyRequest,
  type OnlineEvaluationRestDatasetTestInput,
  type OnlineEvaluationRestDatasetTestResult,
  type OnlineEvaluationRestPreview,
  type OnlineEvaluationRestPreviewInput,
  type OnlineEvaluationRestSpending,
  type OnlineEvaluationRestTestInput,
  type OnlineEvaluationRestTestResult,
  type OnlineEvaluationTestInput,
  type OnlineEvaluationTestResult,
  type OnlineEvaluationTestSpendingRequest,
  type OnlineEvaluationTestStart,
  OnlineEvaluationTestUnavailableError,
} from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { canReadEvaluationContent } from "@langwatch/trace-contract";

import { backtestTallyOf } from "../../../rules/evaluation-backtest.rules.ts";
import { DRAFT_TOPIC_TEST_TRACES } from "../../../rules/evaluation-draft-test.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { ConfiguredJudge } from "../../../services/evaluation-configured-judge.service.ts";
import type { OnlineEvaluationReaderService } from "../../../services/online-evaluation-reader.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type {
  OnlineEvaluationKey,
  OnlineEvaluationKeyRunnerService,
  OnlineEvaluationKeyRuns,
} from "./online-evaluation-key-runner.service.ts";
import { OnlineEvaluationSpendingGate } from "./online-evaluation-spending-gate.service.ts";
import type {
  OnlineEvaluationTestRunJudge,
  OnlineEvaluationTestRunJudgeService,
} from "./online-evaluation-test-run-judge.service.ts";
import type {
  OnlineEvaluationTestAllowance,
  OnlineEvaluationTestLimit,
  OnlineEvaluationTestSpendingService,
} from "./online-evaluation-test-spending.service.ts";
import type {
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
  runJudges: OnlineEvaluationTestRunJudgeService;
  spending: OnlineEvaluationTestSpendingService;
  runner: OnlineEvaluationKeyRunnerService;
}>;

type RunInput = OnlineEvaluationTestSpendingRequest["input"];

/** What a run was asked to judge, with what, and on which traces. */
type AskedRun = Readonly<{
  input: RunInput;
  saved: MonitorWithEvaluator | undefined;
  scope: OnlineEvaluationTestScope;
  judge: OnlineEvaluationTestRunJudge;
}>;

/** What a paid run needs before its first read: the draft, its allowance and the bound runs. */
type PaidRun = Readonly<{
  draft: Draft;
  allowance: OnlineEvaluationTestAllowance;
  runs: OnlineEvaluationKeyRuns;
}>;

/**
 * Previews and tests an online evaluation for an API key, on the page's own services.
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
    const { limit, window, traceIds, conversationIds, monitorId } = request.input;
    const { draft, allowance, runs } = await this.open(request);
    const result = await runs.tests.test({
      input: {
        projectId,
        draft,
        limit,
        ...windowOf({ window, level: draft.level }),
        ...(traceIds === undefined ? {} : { traceIds }),
        ...(conversationIds === undefined ? {} : { conversationIds }),
        ...(monitorId === undefined ? {} : { monitorId }),
      },
      by: runs.by,
    });
    const agreement = agreementOf(result);
    return { ...result, ...agreement, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  async testOnDataset(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestDatasetTestInput>,
  ): Promise<OnlineEvaluationRestDatasetTestResult> {
    const { projectId, by } = request;
    const { datasetId, columns, expectedColumn, limit } = request.input;
    const { draft, allowance, runs } = await this.open(request);
    const result = await runs.datasetTests.backtest({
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
    const { draft, allowance, runs } = await this.open(request);
    const { level: _level, query: _query, mappings: _mappings, schedule: _none, ...judge } = draft;
    const result = await runs.datasetTests.testRows({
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
    input,
  }: OnlineEvaluationTestSpendingRequest): Promise<OnlineEvaluationTestStart> {
    const asked = await this.read({ projectId, input });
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
  private async read({ projectId, input }: OnlineEvaluationTestSpendingRequest): Promise<AskedRun> {
    const { subjects, runJudges } = this.deps;
    await this.assertOn(projectId);
    const subject: OnlineEvaluationTestSubject = input;
    const [saved] = await subjects.findSaved({ projectId, subject });
    const scope = readsTraces(input) ? subjects.scopeOf({ subject, saved }) : UNREAD_SCOPE;
    const judge = await subjects.judgeOf({ projectId, subject, saved });
    // Topics are found in a window of traces, so a yes to a dataset's rows would buy a refusal.
    if (!readsTraces(input) && isTopicClusteringEngine(judge.engine)) {
      throw new OnlineEvaluationTestTopicsUnsupportedError();
    }
    return { input, saved, scope, judge: await runJudges.asItRuns({ projectId, judge }) };
  }

  /** Everything that can refuse a paid run, asked before any trace or row is read. */
  private async open({
    projectId,
    input,
    by,
    signal,
    onStart,
  }: OnlineEvaluationKeyRequest<RunInput>): Promise<PaidRun> {
    const { spending, runner } = this.deps;
    const asked = await this.read({ projectId, input });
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
function readsTraces(input: RunInput): input is OnlineEvaluationRestTestInput {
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
  const { workflowId, workflowVersionId, standIns } = judge;
  return {
    ...limit,
    ...(saved === undefined
      ? { subject: "evaluator", name: judge.name }
      : { subject: "online evaluation", name: saved.name }),
    most: mostJudged({ input, judge }),
    runsOn: {
      ...(readsTraces(input) ? { scope } : {}),
      judge: {
        ...judgedWithOf(judge),
        workflowId,
        workflowVersionId,
        ...(standIns.length === 0 ? {} : { standIns: standIns.map(judgedWithOf) }),
      },
    },
  };
}

/** What decides how a judge answers and what a call of it costs. */
function judgedWithOf({
  resolved: { evaluatorType, evaluatorVersion },
  engine,
  settings,
}: ConfiguredJudge): Readonly<Record<string, unknown>> {
  return { evaluatorType, evaluatorVersion, engine, settings };
}

/** How many answers match the stored ones; empty when none was set beside them. */
function agreementOf({
  traces,
}: OnlineEvaluationTestResult): Pick<OnlineEvaluationRestTestResult, "agreement"> {
  const compared = traces.flatMap(({ agrees }) => (agrees === undefined ? [] : [agrees]));
  return compared.length === 0 ? {} : { agreement: backtestTallyOf(compared) };
}

/** The most a run judges, in words. Traces picked by id are all judged, whatever the limit. */
function mostJudged({
  input,
  judge,
}: {
  input: RunInput;
  judge: OnlineEvaluationTestRunJudge;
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
  judge: OnlineEvaluationTestRunJudge;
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
