/**
 * The signal that stops a page already under way once its run is asked to stop. The check between
 * pages is the page service's own; this is what cuts one that is part way through judging.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import { createLogger } from "@langwatch/observability";

import type { InstantEvalCancellationRepository } from "../repositories/instant-eval-cancellation.repository.ts";
import { INSTANT_EVAL_CANCEL_POLL_MS } from "../rules/instant-eval-page-stop.rules.ts";

const logger = createLogger("langwatch:instant-eval:judge-page");

type InstantEvalCancellationWatchDeps = {
  cancellation: Pick<InstantEvalCancellationRepository, "isRequested">;
};

export class InstantEvalCancellationWatchService {
  static create(deps: InstantEvalCancellationWatchDeps): InstantEvalCancellationWatchService {
    return new InstantEvalCancellationWatchService(deps);
  }

  private constructor(private readonly deps: InstantEvalCancellationWatchDeps) {}

  /** An abort signal that fires once the run has been asked to stop. */
  watch({ projectId, runId }: { projectId: string; runId: string }): {
    signal: AbortSignal;
    stop: () => void;
  } {
    const controller = new AbortController();
    const timer = setInterval(() => {
      void this.deps.cancellation
        .isRequested({ runId })
        .then((isRequested) => {
          if (isRequested) controller.abort();
        })
        .catch((error: unknown) => {
          // A read that fails leaves the page running, which is the safe
          // direction: the between-pages check still stops the run.
          logger.warn(
            { projectId, runId, error },
            "Instant Eval cancellation check failed mid-page",
          );
        });
    }, INSTANT_EVAL_CANCEL_POLL_MS);
    timer.unref?.();

    return { signal: controller.signal, stop: () => clearInterval(timer) };
  }
}
