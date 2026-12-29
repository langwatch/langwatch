/**
 * A monitor on LangWatch Evals (preview) decides whether its judge is routed before it recalls,
 * and keys recall and the kept row on that judge, so LangWatch's routed and unrouted judges never
 * serve each other's verdicts. Through the real command, receipt and execution services.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_RESULTS_FLAG,
  type InstantEvalJudgeModel,
  type InstantEvalMonitorJudgementAnswer,
  type InstantEvalMonitorJudgment,
} from "@langwatch/instant-eval-contract";
import type {
  InstantEvalJudgeApi,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { EvaluationInstantEvalResults } from "../channels/evaluation-instant-eval-results.channel.ts";
import { MemoryEvaluationInstantEvalResultsChannel } from "../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { EvaluationMonitorJudgmentsService } from "../features/execution/services/evaluation-monitor-judgments.service.ts";
import { EvaluationJudgeRoutingService } from "../services/evaluation-judge-routing.service.ts";
import { buildExecuteCommand } from "./support/evaluation-execution.fixtures.ts";
import { buildInstantEvalMonitor, reportedOf } from "./support/instant-eval-monitor.fixtures.ts";

const ROUTED: InstantEvalJudgeModel = { kind: "langwatch_routed", route: { job: "llm_judge" } };
const UNROUTED: InstantEvalJudgeModel = { kind: "langwatch" };

const politeJudge: InstantEvalJudgeApi["judge"] = async () => ({
  outcome: "judged",
  judgement: {
    verdicts: [{ questionId: "judge", probability: 0.9 }],
    inputTokens: 500,
    isTextTruncated: false,
  },
  priceUsd: 0.0004,
});

/** Instant-eval's kept results in process, logging the judge model each call asks under. */
class LoggedResults implements EvaluationInstantEvalResults {
  readonly asked: { operation: "find" | "keep"; judgeModel: InstantEvalJudgeModel }[] = [];
  private readonly kept = MemoryEvaluationInstantEvalResultsChannel.create();

  findMonitorJudgments(input: InstantEvalMonitorJudgment): Promise<InstantEvalVerdict[]> {
    this.asked.push({ operation: "find", judgeModel: input.judgeModel });
    return this.kept.findMonitorJudgments(input);
  }

  keepMonitorJudgment(
    input: InstantEvalMonitorJudgment & { judgement: InstantEvalMonitorJudgementAnswer },
  ): Promise<void> {
    this.asked.push({ operation: "keep", judgeModel: input.judgeModel });
    return this.kept.keepMonitorJudgment(input);
  }
}

/**
 * A monitor on LangWatch Evals (preview), the id the fixture saves, with kept results on and the
 * judge router flag as the test sets it; every flag read is logged in order.
 */
function routableMonitor() {
  const state = { isRouterOn: false };
  const flagReads: string[] = [];
  const results = new LoggedResults();
  const flags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (flagKey) => {
      flagReads.push(flagKey);
      if (flagKey === INSTANT_EVAL_RESULTS_FLAG) return true;
      if (flagKey === "release_instant_evals_judge_router") return state.isRouterOn;
      return false;
    },
  });
  const monitor = buildInstantEvalMonitor({
    judge: politeJudge,
    monitorJudgments: EvaluationMonitorJudgmentsService.create({ results, flags }),
    judgeRouting: EvaluationJudgeRoutingService.create({ flags }),
  });
  const evaluate = (evaluationId: string) =>
    monitor.handler.handle(
      buildExecuteCommand({ evaluationId, evaluatorType: "langevals/llm_boolean" }),
    );

  return { state, flagReads, results, calls: monitor.calls, evaluate };
}

describe("Instant Evals judge on a monitor, routed or not, with kept results", () => {
  describe("given a monitor on LangWatch Evals (preview) that judged a trace with the router off", () => {
    describe("when the router is turned on and it evaluates the same trace", () => {
      /** @scenario "A monitor's routed and unrouted LangWatch judges never recall each other's verdicts" */
      it("judges again on the llm_judge route, then recalls only each judge's own verdict", async () => {
        const monitor = routableMonitor();
        await monitor.evaluate("eval-1");

        monitor.state.isRouterOn = true;
        const routed = await monitor.evaluate("eval-2");

        expect(monitor.calls).toHaveLength(2);
        expect(monitor.calls[0]).not.toHaveProperty("route");
        expect(monitor.calls[1]?.route).toEqual({ job: "llm_judge" });
        expect(reportedOf(routed).passed).toBe(true);
        expect(monitor.results.asked).toEqual([
          { operation: "find", judgeModel: UNROUTED },
          { operation: "keep", judgeModel: UNROUTED },
          { operation: "find", judgeModel: ROUTED },
          { operation: "keep", judgeModel: ROUTED },
        ]);

        monitor.state.isRouterOn = false;
        const unrouted = await monitor.evaluate("eval-3");
        monitor.state.isRouterOn = true;
        await monitor.evaluate("eval-4");

        expect(monitor.calls).toHaveLength(2);
        expect(reportedOf(unrouted).passed).toBe(true);
      });
    });
  });

  describe("given a monitor on LangWatch Evals (preview) with the judge router on", () => {
    describe("when it evaluates a trace", () => {
      /** @scenario "A monitor's routing is decided before recall and keys it" */
      it("reads the router flag before the kept-results flag, and recalls under the routed judge", async () => {
        const monitor = routableMonitor();
        monitor.state.isRouterOn = true;

        await monitor.evaluate("eval-1");

        expect(monitor.flagReads).toEqual([
          "instant_evals_hosted_disabled",
          "release_instant_evals_judge_router",
          "instant_evals_hosted_classifier_only",
          INSTANT_EVAL_RESULTS_FLAG,
        ]);
        expect(monitor.results.asked[0]).toEqual({ operation: "find", judgeModel: ROUTED });
      });
    });
  });
});
