import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { RestProjectCredentialPrincipal } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluationCostRecord, OnlineEvaluationReader } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { EvaluationTopics } from "../../../channels/evaluation-topics.channel.ts";
import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import { OUT_OF_TIME } from "../../../rules/evaluation-draft-test.rules.ts";
import {
  judgeCallCostOf,
  REQUEST_CLOSED,
  SPENDING_LIMIT_REACHED,
  topicCallCostOf,
  withoutUnreadCost,
} from "../../../rules/online-evaluation-test-spending.rules.ts";
import type { OnlineEvaluationReaderService } from "../../../services/online-evaluation-reader.service.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { EvaluationDraftBacktestService } from "./evaluation-draft-backtest.service.ts";
import type { EvaluationDraftExamplesService } from "./evaluation-draft-examples.service.ts";
import { EvaluationDraftTestService } from "./evaluation-draft-test.service.ts";
import type { EvaluationDraftTraceReadDeps } from "./evaluation-draft-trace-read.service.ts";
import { EvaluationTraceBacktestService } from "./evaluation-trace-backtest.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";
import type {
  OnlineEvaluationSpendingGate,
  SpendingRefusal,
} from "./online-evaluation-spending-gate.service.ts";

type Runner = Pick<EvaluationVerdictRunService, "runDraft">;
type Costs = Pick<EvaluationCostService, "recordEntry">;
export type OnlineEvaluationKey = Extract<OnlineEvaluationReader, { credential: unknown }>;

type OnlineEvaluationKeyRunnerDeps = Omit<
  EvaluationDraftTraceReadDeps,
  "traces" | "analytics" | "monitors"
> &
  Readonly<{
    analytics: Omit<EvaluationDraftTraceReadDeps["analytics"], "resolveRunCaller">;
    monitors: Pick<MonitorApi, "describeQuery" | "findById">;
    runner: Runner;
    costs: Costs;
    topics: EvaluationTopics;
    runs: Pick<EvaluationRunRepository, "findTraceEvaluations">;
    datasets: Pick<DatasetApi, "findDatasetPage">;
    authz: Pick<AuthzApi, "authorizeInternal">;
    readers: Pick<OnlineEvaluationReaderService, "protectionsOf" | "queryCallerOf">;
  }>;

/** The page's own test and backtests, bound to one request of a key. */
export type OnlineEvaluationKeyRuns = Readonly<{
  /** What the services call the key: the id on their cost rows and topic windows. */
  by: Readonly<{ id: string }>;
  tests: EvaluationDraftTestService;
  traceBacktests: EvaluationTraceBacktestService;
  datasetBacktests: EvaluationDraftBacktestService;
}>;

const REFUSED_ROWS = {
  limit: SPENDING_LIMIT_REACHED,
  closed: REQUEST_CLOSED,
  out_of_time: OUT_OF_TIME,
} as const satisfies Record<SpendingRefusal, unknown>;

/** A key's judge is read at the version it runs, so its engine already holds its examples. */
const JUDGE_WITH_ITS_OWN_EXAMPLES: Pick<EvaluationDraftExamplesService, "taught"> = {
  taught: async ({ draft }) => draft,
};

/** The key as a cost row names it; an access token acts as its person. */
function payerOf(credential: RestProjectCredentialPrincipal): {
  id: string;
  named: Readonly<Record<string, string>>;
} {
  if (credential.kind === "cliAccessToken") {
    return { id: credential.userId, named: { user_id: credential.userId } };
  }
  const id = credential.kind === "apiKey" ? credential.apiKeyId : "project-key";
  return { id, named: { api_key_id: id } };
}

/**
 * Runs what the page's Test it, preview and backtests run, as an API key: the key's own reads in
 * place of a member's, and every judge call through the request's spending gate.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
export class OnlineEvaluationKeyRunnerService {
  static create(deps: OnlineEvaluationKeyRunnerDeps): OnlineEvaluationKeyRunnerService {
    return new OnlineEvaluationKeyRunnerService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationKeyRunnerDeps) {}

  runsFor({
    projectId,
    by,
    gate,
  }: {
    projectId: string;
    by: OnlineEvaluationKey;
    gate: OnlineEvaluationSpendingGate;
  }): OnlineEvaluationKeyRuns {
    const { deps } = this;
    const { id, named } = payerOf(by.credential);
    const traces: Pick<TraceApi, "resolveViewerProtections"> = {
      resolveViewerProtections: () => deps.readers.protectionsOf({ projectId, by }),
    };
    const runner = gatedRunner({ runner: deps.runner, gate });
    const costs = costsNaming({ costs: deps.costs, named });
    const { flag, execution } = deps;
    const tests = EvaluationDraftTestService.create({
      ...deps,
      analytics: this.analyticsAs({ projectId, by }),
      traces,
      runner,
      costs,
      topics: gatedTopics({ topics: deps.topics, gate }),
      examples: JUDGE_WITH_ITS_OWN_EXAMPLES,
    });
    return {
      by: { id },
      tests,
      traceBacktests: EvaluationTraceBacktestService.create({
        tests,
        runs: deps.runs,
        monitors: deps.monitors,
        authz: deps.authz,
        traces,
      }),
      datasetBacktests: EvaluationDraftBacktestService.create({
        flag,
        datasets: deps.datasets,
        runner,
        costs,
        traces,
        execution,
        ...(deps.deadlineMs === undefined ? {} : { deadlineMs: deps.deadlineMs }),
      }),
    };
  }

  /** The reads of a test, run as the key. */
  private analyticsAs({
    projectId,
    by,
  }: {
    projectId: string;
    by: OnlineEvaluationKey;
  }): Pick<AnalyticsApi, keyof EvaluationDraftTraceReadDeps["analytics"]> {
    const { analytics, readers } = this.deps;
    return {
      resolveRunCaller: () => readers.queryCallerOf({ projectId, by }),
      describeLangWatchQLStatement: (input) => analytics.describeLangWatchQLStatement(input),
      validateLangWatchQL: (input) => analytics.validateLangWatchQL(input),
      executeLangWatchQLPass: (input) => analytics.executeLangWatchQLPass(input),
      hydrateLangWatchQLTextPage: (input) => analytics.hydrateLangWatchQLTextPage(input),
      assertLangWatchQLWithinBounds: (input) => analytics.assertLangWatchQLWithinBounds(input),
    };
  }
}

function gatedRunner({
  runner,
  gate,
}: {
  runner: Runner;
  gate: OnlineEvaluationSpendingGate;
}): Runner {
  return {
    runDraft: (input) =>
      gate.run({
        call: async () => {
          const result = await runner.runDraft(input);
          return gate.isCostReadable ? result : withoutUnreadCost(result);
        },
        costOf: judgeCallCostOf,
        refused: (reason) => REFUSED_ROWS[reason],
        deadline: input.signal,
      }),
  };
}

function gatedTopics({
  topics,
  gate,
}: {
  topics: EvaluationTopics;
  gate: OnlineEvaluationSpendingGate;
}): EvaluationTopics {
  return {
    clusterWindow: (input) =>
      gate.run({
        call: () => topics.clusterWindow(input),
        costOf: topicCallCostOf,
        refused: (reason) => {
          throw new Error(`The window was not grouped: ${REFUSED_ROWS[reason].details}`);
        },
        deadline: input.signal,
      }),
  };
}

/** The cost rows of a test, naming the key in place of a member. */
function costsNaming({
  costs,
  named,
}: {
  costs: Costs;
  named: Readonly<Record<string, string>>;
}): Costs {
  return {
    recordEntry: (entry: EvaluationCostRecord) => {
      const { user_id: _member, ...judged } = entry.extraInfo ?? {};
      return costs.recordEntry({ ...entry, extraInfo: { ...judged, ...named } });
    },
  };
}
