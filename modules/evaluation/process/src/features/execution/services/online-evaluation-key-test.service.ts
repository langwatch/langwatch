import {
  type EvaluatorRestTestInput,
  type EvaluatorRestTestResult,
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
import { canReadEvaluationContent } from "@langwatch/trace-contract";

import { DRAFT_TOPIC_TEST_TRACES } from "../../../rules/evaluation-draft-test.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import { testCostIsReadable } from "../../../rules/online-evaluation-test-spending.rules.ts";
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

  async test({
    projectId,
    input: { limit, window, traceIds, conversationIds, limitUsd, ...subject },
    by,
    signal,
  }: OnlineEvaluationKeyRequest<OnlineEvaluationRestTestInput>): Promise<OnlineEvaluationRestTestResult> {
    const { draft, allowance, runs } = await this.open({
      projectId,
      subject,
      limitUsd,
      by,
      signal,
    });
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

  async backtest({
    projectId,
    input: { limit, window = { days: 7 }, traceIds, conversationIds, limitUsd, ...subject },
    by,
    signal,
  }: OnlineEvaluationKeyRequest<OnlineEvaluationRestBacktestInput>): Promise<OnlineEvaluationRestBacktestResult> {
    const { draft, allowance, runs } = await this.open({
      projectId,
      subject,
      limitUsd,
      by,
      signal,
    });
    const result = await runs.traceBacktests.backtest({
      input: {
        projectId,
        draft,
        limit,
        window,
        monitorId: subject.monitorId ?? null,
        ...(traceIds === undefined ? {} : { traceIds }),
        ...(conversationIds === undefined ? {} : { conversationIds }),
      },
      by: runs.by,
    });
    return { ...result, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  async backtestOnDataset({
    projectId,
    input: { datasetId, columns, expectedColumn, limit, limitUsd, ...subject },
    by,
    signal,
  }: OnlineEvaluationKeyRequest<OnlineEvaluationRestDatasetBacktestInput>): Promise<OnlineEvaluationRestDatasetBacktestResult> {
    const { draft, allowance, runs } = await this.open({
      projectId,
      subject,
      limitUsd,
      by,
      signal,
      scope: UNREAD_SCOPE,
    });
    const result = await runs.datasetBacktests.backtest({
      input: { projectId, draft, datasetId, columns, expectedColumn, limit },
      by: runs.by,
    });
    return { ...result, ...(await this.spendingOf({ projectId, by, allowance })) };
  }

  /** An evaluator on rows the caller typed, saved or described in the request. */
  async testEvaluator({
    projectId,
    input: { rows, limitUsd, ...subject },
    by,
    signal,
  }: OnlineEvaluationKeyRequest<EvaluatorRestTestInput>): Promise<EvaluatorRestTestResult> {
    const { draft, allowance, runs } = await this.open({
      projectId,
      subject,
      limitUsd,
      by,
      signal,
      scope: UNREAD_SCOPE,
    });
    const { level: _level, query: _query, mappings: _mappings, schedule: _none, ...judge } = draft;
    const result = await runs.datasetBacktests.testRows({
      input: {
        projectId,
        draft: judge,
        rows: rows.map(({ id, expected, ...row }, index) => ({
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
    input: { limitUsd, ...input },
  }: OnlineEvaluationTestSpendingRequest): Promise<OnlineEvaluationTestStart> {
    const readsTraces = !("datasetId" in input || "rows" in input);
    const { saved, judge } = await this.read({
      projectId,
      subject: input,
      given: readsTraces ? undefined : UNREAD_SCOPE,
    });
    const monitorId = saved?.id;
    const limit = await this.deps.spending.limitOf({ projectId, monitorId, judge, limitUsd });
    if (!limit.isPaid) return limit;
    return {
      ...limit,
      ...(saved === undefined
        ? { subject: "evaluator", name: judge.name }
        : { subject: "online evaluation", name: saved.name }),
      most: mostJudged({ input, judge }),
      isCostReadable: testCostIsReadable({
        evaluatorType: judge.resolved.evaluatorType,
        engine: judge.engine,
      }),
    };
  }

  /** What the request names, read in the order its refusals are answered. */
  private async read({
    projectId,
    subject,
    given,
  }: {
    projectId: string;
    subject: OnlineEvaluationTestSubject;
    given: OnlineEvaluationTestScope | undefined;
  }) {
    const { subjects } = this.deps;
    await this.assertOn(projectId);
    const [saved] = await subjects.findSaved({ projectId, subject });
    const scope = given ?? subjects.scopeOf({ subject, saved });
    const judge = await subjects.judgeOf({ projectId, subject, saved });
    return { saved, scope, judge };
  }

  /** Everything that can refuse a paid run, asked before any trace or row is read. */
  private async open({
    projectId,
    subject,
    limitUsd,
    by,
    signal,
    scope: given,
  }: {
    projectId: string;
    subject: OnlineEvaluationTestSubject;
    limitUsd: number | undefined;
    by: OnlineEvaluationKey;
    signal: AbortSignal | undefined;
    /** A dataset's run reads no query, so none is needed or priced. */
    scope?: OnlineEvaluationTestScope;
  }): Promise<PaidRun> {
    const { spending, runner } = this.deps;
    const { saved, scope, judge } = await this.read({ projectId, subject, given });
    const allowance = await spending.allow({
      projectId,
      monitorId: saved?.id,
      judge,
      limitUsd,
      scope: given === undefined ? scope : undefined,
      by,
      closed: signal,
    });
    return {
      draft: draftOf({ scope, judge }),
      allowance,
      runs: runner.runsFor({ projectId, by, gate: allowance.gate }),
    };
  }

  private async spendingOf({
    projectId,
    by,
    allowance: { gate, limitUsd },
  }: {
    projectId: string;
    by: OnlineEvaluationKey;
    allowance: OnlineEvaluationTestAllowance;
  }): Promise<OnlineEvaluationRestSpending> {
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

/** The most a run judges, in words. Traces picked by id are all judged, whatever the limit. */
function mostJudged({
  input,
  judge,
}: {
  input: OnlineEvaluationTestSpendingRequest["input"];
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
    evaluatorVersion,
  };
}
