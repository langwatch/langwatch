/** What a background backtest's process does: judge a page, record the ending (ADR-281). */
import { type IntentExecutor, isOutboxRetryRefused } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";

import type { EvaluationBacktestCommandsService } from "../features/backtest/services/evaluation-backtest-commands.service.ts";
import type { EvaluationBacktestPageService } from "../features/backtest/services/evaluation-backtest-page.service.ts";
import type { FinishBacktest, JudgeBacktestPage } from "./evaluation-backtest.process.ts";

const logger = createLogger("langwatch:evaluation:backtest");

export const BACKTEST_MAX_ATTEMPTS = 5;

export type BacktestIntentDeps = Readonly<{
  pages: Pick<EvaluationBacktestPageService, "judgePage">;
  commands: Pick<EvaluationBacktestCommandsService, "finished">;
}>;

/** The error's own code when it has one, so the member reads why; else the unknown one. */
function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return isOutboxRetryRefused(error) && typeof code === "string" ? code : "internal_error";
}

/** Judges the page; one that cannot be judged ends the run with its reason, never silently. */
export function judgeBacktestPage({
  pages,
  commands,
}: BacktestIntentDeps): IntentExecutor<JudgeBacktestPage> {
  return async ({ backtestId, page }, { projectId, attempt }) => {
    try {
      await pages.judgePage({ projectId, backtestId, page });
    } catch (error) {
      if (!isOutboxRetryRefused(error) && attempt < BACKTEST_MAX_ATTEMPTS) throw error;
      logger.warn({ projectId, backtestId, page, error }, "A backtest page could not be judged");
      await commands.finished({
        projectId,
        backtestId,
        outcome: "failed",
        errorCode: codeOf(error),
      });
    }
  };
}

export function finishBacktest({
  commands,
}: Pick<BacktestIntentDeps, "commands">): IntentExecutor<FinishBacktest> {
  return (intent, { projectId }) => commands.finished({ projectId, ...intent });
}
