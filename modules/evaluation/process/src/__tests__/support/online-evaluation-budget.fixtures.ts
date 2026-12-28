/** An online evaluation's budget check over a gateway that answers as the test says. ADR-275. */
import type { EventingCommands, EventingCommandSender } from "@langwatch/eventing";
import type {
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetStop,
} from "@langwatch/gateway-contract";
import type { Logger } from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";

import { MemoryProviderSpendChannel } from "../../channels/memory/memory.provider-spend.channel.ts";
import type {
  RecordOnlineEvaluationCappedCommandData,
  RecordOnlineEvaluationResumedCommandData,
} from "../../eventing/evaluation-lifecycle.events.ts";
import type { EvaluationLifecyclePipeline } from "../../eventing/evaluation-lifecycle.pipeline.ts";
import { EvaluationEditorFlagService } from "../../features/execution/services/evaluation-editor-flag.service.ts";
import {
  type OnlineEvaluationBudgetAnswer,
  OnlineEvaluationBudgetService,
} from "../../features/execution/services/online-evaluation-budget.service.ts";
import { spendDayOf } from "../../rules/online-evaluation-budget.rules.ts";
import { EvaluationLifecycleService } from "../../services/evaluation-lifecycle.service.ts";

/** The evaluation's own daily cap of 1 USD, spent for today. */
export function dailyCapSpent(
  overrides: Partial<OnlineEvaluationBudgetStop> = {},
): OnlineEvaluationBudgetCheck {
  return {
    decision: "stop",
    stop: {
      budget: { kind: "daily_cap" },
      limitUsd: 1,
      spentUsd: 1.02,
      resumesAt: spendDayOf(nowEpochMs()).endsAt,
      ...overrides,
    },
  };
}

export function budgetSpent(
  overrides: Partial<OnlineEvaluationBudgetStop> = {},
): OnlineEvaluationBudgetCheck {
  return dailyCapSpent({
    budget: { kind: "budget", id: "budget-1", name: "Company AI", scope: "ORGANIZATION" },
    limitUsd: 100,
    spentUsd: 100.4,
    ...overrides,
  });
}

/** The module's own budget service; `answer` is what the gateway says, or throws. */
export function budgetHarness({
  answer = { decision: "allow" },
  flag = true,
  failedRecords = 0,
  failedResumes = 0,
  logger,
}: {
  answer?: OnlineEvaluationBudgetCheck | Error;
  flag?: boolean;
  /** How many stops fail to be recorded before one succeeds. */
  failedRecords?: number;
  /** How many ends of a stop fail to be recorded before one succeeds. */
  failedResumes?: number;
  logger?: Logger;
} = {}) {
  /** `fresh` answers a check that reads the ledger now, when it differs from `answer`. */
  const gateway: {
    answer: typeof answer;
    fresh?: OnlineEvaluationBudgetCheck;
    /** Limits `fresh` to checks that name this model. */
    freshModel?: string;
  } = { answer };
  const channel = MemoryProviderSpendChannel.create({
    check: async ({ isFresh, model }) => {
      const isForModel = gateway.freshModel === undefined || gateway.freshModel === model;
      if (isFresh && gateway.fresh && isForModel) return gateway.fresh;
      if (gateway.answer instanceof Error) throw gateway.answer;
      return gateway.answer;
    },
  });
  const stops: RecordOnlineEvaluationCappedCommandData[] = [];
  const resumed: RecordOnlineEvaluationResumedCommandData[] = [];
  let failuresLeft = failedRecords;
  let resumeFailuresLeft = failedResumes;
  const lifecycle = EvaluationLifecycleService.create();
  lifecycle.connect(
    createApiFixture<EventingCommands<EvaluationLifecyclePipeline>>({
      recordOnlineEvaluationCapped: createApiFixture<
        EventingCommandSender<RecordOnlineEvaluationCappedCommandData>
      >({
        send: async (stop) => {
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            throw new Error("the lifecycle pipeline is down");
          }
          stops.push(stop);
        },
      }),
      recordOnlineEvaluationResumed: createApiFixture<
        EventingCommandSender<RecordOnlineEvaluationResumedCommandData>
      >({
        send: async (resume) => {
          if (resumeFailuresLeft > 0) {
            resumeFailuresLeft -= 1;
            throw new Error("the lifecycle pipeline is down");
          }
          resumed.push(resume);
        },
      }),
    }),
  );
  const deps = {
    budgets: channel,
    lifecycle,
    editorFlag: EvaluationEditorFlagService.create({
      flags: { isEnabled: async () => flag },
      projects: { findOrganizationId: async () => "organization-test" },
    }),
    ...(logger ? { logger } : {}),
  };
  const budgets = OnlineEvaluationBudgetService.create(deps);
  return { budgets, budgetDeps: deps, channel, gateway, resumed, stops };
}

/** What the budget service answers for an evaluation whose daily cap is spent. */
export function stoppedByDailyCap(): OnlineEvaluationBudgetAnswer {
  const check = dailyCapSpent();
  if (check.decision !== "stop") throw new Error("a spent daily cap stops the evaluation");
  return { kind: "stopped", stop: check.stop };
}
