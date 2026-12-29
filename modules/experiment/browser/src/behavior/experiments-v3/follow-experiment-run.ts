/**
 * A run goes on at the server when the page's stream breaks, so the page opens its stream again
 * by the run's id. Design: modules/experiment/specs/experiment-run-execution.md section 7.
 */
import { FetchSSERefusedError, fetchSSE } from "@langwatch/browser-host/fetch-sse";
import type { EvaluationV3Event } from "@langwatch/experiment-contract";
import { nowInstant } from "@langwatch/time";

/** The waits before each attempt to open the stream again; the last one repeats. */
const RETRY_WAITS_MS = [1_000, 2_000, 4_000, 8_000];
/** How long the page keeps trying after it last heard of the run. */
const GIVE_UP_AFTER_MS = 5 * 60_000;
/** How long a run may stay unknown: the server that took it may not have recorded it yet. */
const UNKNOWN_RUN_AFTER_MS = 30_000;

/** How following a run ended: with the run, or without knowing how the run ended. */
export type FollowOutcome = "ended" | "unknown_run" | "out_of_reach";

/** Reads one stream until it closes, and answers why it failed when it did. */
const readStream = async ({
  projectId,
  runId,
  onEvent,
}: {
  projectId: string;
  runId: string;
  onEvent: (event: EvaluationV3Event) => void;
}): Promise<Error | undefined> => {
  let failure: Error | undefined;
  await fetchSSE<EvaluationV3Event>({
    endpoint: "/api/experiments/execute/follow",
    payload: { projectId, runId },
    onEvent,
    shouldStopProcessing: (event) => event.type === "done" || event.type === "stopped",
    answerTimeout: 30_000,
    timeout: 30_000,
    chunkTimeout: 300_000,
    onError: (error) => {
      failure = error;
    },
  });
  return failure;
};

/** Follows the run until it ends, opening its stream again each time it breaks. */
export const followExperimentRun = async ({
  projectId,
  runId,
  onEvent,
  hasEnded,
}: {
  projectId: string;
  runId: string;
  onEvent: (event: EvaluationV3Event) => void;
  /** Whether an event so far said that the run ended. */
  hasEnded: () => boolean;
}): Promise<FollowOutcome> => {
  let lastHeardAt = nowInstant().epochMilliseconds;
  let attempt = 0;
  while (nowInstant().epochMilliseconds - lastHeardAt < GIVE_UP_AFTER_MS) {
    const waitMs = RETRY_WAITS_MS[Math.min(attempt, RETRY_WAITS_MS.length - 1)]!;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    attempt += 1;
    let hasHeard = false;
    const failure = await readStream({
      projectId,
      runId,
      onEvent: (event) => {
        hasHeard = true;
        attempt = 0;
        onEvent(event);
      },
    });
    if (hasEnded()) return "ended";
    // A stream may say nothing for minutes while a cell runs: it was heard of until it broke.
    if (hasHeard) lastHeardAt = nowInstant().epochMilliseconds;

    const refusedWith = failure instanceof FetchSSERefusedError ? failure.httpStatus : undefined;
    if (refusedWith === 401 || refusedWith === 403) return "out_of_reach";
    const unheardMs = nowInstant().epochMilliseconds - lastHeardAt;
    if (refusedWith === 404 && unheardMs >= UNKNOWN_RUN_AFTER_MS) return "unknown_run";
  }
  return "out_of_reach";
};
