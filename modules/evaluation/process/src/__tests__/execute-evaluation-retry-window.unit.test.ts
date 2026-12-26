import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { EvaluatorExecutionError, evaluatorFailureHintOf } from "@langwatch/evaluation-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ExecuteEvaluationCommand } from "../eventing/evaluation-execution.intent.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  DEFAULT_RETRY_WINDOW_MS,
} from "./support/evaluation-execution.fixtures.ts";

/** What langevals-evaluator.service.ts throws while the evaluator service is not up. */
function notUpYet(): EvaluatorExecutionError {
  return new EvaluatorExecutionError("Evaluator cannot be reached", {
    meta: { evaluatorType: "custom/test", retryAfterMs: 5_000 },
    httpStatus: 503,
    retryable: true,
  });
}

/** What a run throws while too many code runs are in progress in the sandbox. */
function sandboxBusy(): EvaluatorExecutionError {
  return new EvaluatorExecutionError(evaluatorFailureHintOf("evaluator_busy"), {
    meta: { evaluatorType: "code/evaluator-1", retryAfterMs: 5_000, retryBacksOff: false },
    httpStatus: 503,
    retryable: true,
  });
}

/** A first attempt, on a trace that ran two days ago. */
function firstAttempt() {
  return buildExecuteCommand({ occurredAt: nowInstant().epochMilliseconds - 48 * 60 * 60_000 });
}

/** A later attempt of an evaluation first tried `ms` ago. */
function firstTriedAgo(ms: number, attempt: number) {
  const { occurredAt } = firstAttempt().data;
  return buildExecuteCommand({
    occurredAt,
    attempt,
    firstAttemptAt: nowInstant().epochMilliseconds - ms,
  });
}

describe("an evaluation whose evaluator service is not up", () => {
  describe("when its first attempt fails inside the retry window", () => {
    /**
     * @scenario "An evaluator called before the evaluator service is up is retried, not recorded as a failure"
     * @scenario "Each failed attempt records an attempt event with its number, error and next try"
     * @scenario "An evaluator service that is briefly unavailable is called again a bounded number of times"
     */
    it("records attempt 1 and sends attempt 2 after five seconds, from the same first try", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet() });
      const command = firstAttempt();
      const before = nowInstant().epochMilliseconds;

      const events = await EvaluationExecutionIntentService.create(deps).handle(command);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "lw.evaluation.attempt_failed",
        aggregateId: command.data.evaluationId,
        data: {
          evaluationId: command.data.evaluationId,
          attempt: 1,
          error: evaluatorFailureHintOf("evaluator_provider_unavailable"),
        },
      });
      const [event] = events;
      const nextAttemptAt =
        event?.type === "lw.evaluation.attempt_failed" ? event.data.nextAttemptAt : undefined;
      expect(nextAttemptAt).toBeGreaterThanOrEqual(before + 5_000);
      expect(deps.retries.retryEvaluation).toHaveBeenCalledWith({
        data: { ...command.data, attempt: 2, firstAttemptAt: expect.any(Number) },
        delayMs: 5_000,
      });
    });

    /** @scenario "Each failed attempt records an attempt event with its number, error and next try" */
    it("gives each attempt its own job id, apart from the first send", () => {
      const first = buildExecuteCommand().data;
      const second = { ...first, attempt: 2 };
      const third = { ...first, attempt: 3 };

      expect(ExecuteEvaluationCommand.makeRetryJobId(second)).not.toBe(
        ExecuteEvaluationCommand.makeJobId(first),
      );
      expect(ExecuteEvaluationCommand.makeRetryJobId(second)).not.toBe(
        ExecuteEvaluationCommand.makeRetryJobId(third),
      );
    });
  });

  describe("when the trace ran long before the first attempt", () => {
    /** @scenario "The retry window is counted from the first attempt, not from when the trace ran" */
    it("retries, and counts the window from attempt 1", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet() });
      const before = nowInstant().epochMilliseconds;

      await EvaluationExecutionIntentService.create(deps).handle(firstAttempt());

      const [retry] = deps.retries.retryEvaluation.mock.calls[0]!;
      expect(retry.data.firstAttemptAt).toBeGreaterThanOrEqual(before);
      expect(retry.data.firstAttemptAt).toBeLessThanOrEqual(nowInstant().epochMilliseconds);

      const later = buildExecutionDeps({ executionError: notUpYet() });
      const outOfTime = nowInstant().epochMilliseconds - DEFAULT_RETRY_WINDOW_MS;
      await EvaluationExecutionIntentService.create(later).handle(
        buildExecuteCommand({ ...retry.data, firstAttemptAt: outOfTime }),
      );
      expect(later.retries.retryEvaluation).not.toHaveBeenCalled();
    });
  });

  describe("when the previous release queued the retry", () => {
    const queuedBefore = (agoMs: number) =>
      buildExecuteCommand({ occurredAt: nowInstant().epochMilliseconds - agoMs, attempt: 2 });

    /** @scenario "A retry queued by the previous release keeps its old retry window" */
    it("counts the window from the trace event", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet() });
      const service = EvaluationExecutionIntentService.create(deps);

      const events = await service.handle(queuedBefore(DEFAULT_RETRY_WINDOW_MS + 1));
      expect(events).toContainEqual(expect.objectContaining({ type: "lw.evaluation.reported" }));
      expect(deps.retries.retryEvaluation).not.toHaveBeenCalled();

      await service.handle(queuedBefore(60_000));
      expect(deps.retries.retryEvaluation).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a later attempt fails inside the retry window", () => {
    /** @scenario "Each failed attempt records an attempt event with its number, error and next try" */
    it("records that attempt's number and backs off further", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet() });

      const events = await EvaluationExecutionIntentService.create(deps).handle(
        firstTriedAgo(60_000, 3),
      );

      expect(events[0]).toMatchObject({
        type: "lw.evaluation.attempt_failed",
        data: { attempt: 3 },
      });
      expect(deps.retries.retryEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ attempt: 4 }),
          delayMs: 20_000,
        }),
      );
    });
  });

  describe("when it still fails once the retry window has ended", () => {
    /** @scenario "An evaluator service that stays down is recorded as an error once the retry window ends" */
    it("is recorded as an error and sends no further attempt", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet() });

      const events = await EvaluationExecutionIntentService.create(deps).handle(
        firstTriedAgo(DEFAULT_RETRY_WINDOW_MS + 1, 9),
      );

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "lw.evaluation.reported",
          data: expect.objectContaining({ status: "error" }),
        }),
      );
      expect(deps.retries.retryEvaluation).not.toHaveBeenCalled();
    });

    /** @scenario "An evaluator service that stays down is recorded as an error once the retry window ends" */
    it("is recorded as an error when its next attempt would start after the window", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet() });

      const events = await EvaluationExecutionIntentService.create(deps).handle(
        firstTriedAgo(DEFAULT_RETRY_WINDOW_MS - 1_000, 9),
      );

      expect(events).toContainEqual(expect.objectContaining({ type: "lw.evaluation.reported" }));
      expect(deps.retries.retryEvaluation).not.toHaveBeenCalled();
    });

    /** @scenario "An evaluator service that stays down is recorded as an error once the retry window ends" */
    it("follows the deployment's window rather than a fixed one", async () => {
      const deps = buildExecutionDeps({ executionError: notUpYet(), retryWindowMs: 30 * 60_000 });

      const handled = EvaluationExecutionIntentService.create(deps).handle(
        firstTriedAgo(31 * 60_000, 9),
      );

      await expect(handled).resolves.toContainEqual(
        expect.objectContaining({ type: "lw.evaluation.reported" }),
      );
    });
  });
});

describe("an evaluation whose code got no turn in the sandbox", () => {
  /** @scenario "A queued online run whose code got no turn is tried again" */
  it("is tried again after 5 seconds while its retry window is open", async () => {
    const deps = buildExecutionDeps({ executionError: sandboxBusy() });

    await EvaluationExecutionIntentService.create(deps).handle(firstAttempt());

    expect(deps.retries.retryEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({ delayMs: 5_000 }),
    );
  });

  /** @scenario "A run that stays busy is tried again every 5 seconds" */
  it.each([2, 8])("is tried again after 5 seconds when attempt %i fails too", async (attempt) => {
    const deps = buildExecutionDeps({ executionError: sandboxBusy() });

    await EvaluationExecutionIntentService.create(deps).handle(firstTriedAgo(60_000, attempt));

    expect(deps.retries.retryEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempt: attempt + 1 }),
        delayMs: 5_000,
      }),
    );
  });

  /** @scenario "A queued online run that stays busy past the retry window records the error" */
  it("records the busy error, and that it can be tried again, once the window has ended", async () => {
    const deps = buildExecutionDeps({ executionError: sandboxBusy() });

    const events = await EvaluationExecutionIntentService.create(deps).handle(
      firstTriedAgo(DEFAULT_RETRY_WINDOW_MS + 1, 9),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "lw.evaluation.reported",
        data: expect.objectContaining({
          status: "error",
          error: evaluatorFailureHintOf("evaluator_busy"),
        }),
      }),
    );
    expect(deps.retries.retryEvaluation).not.toHaveBeenCalled();
  });
});

describe("an evaluation whose evaluator service timed out", () => {
  describe("when the attempt fails with the timeout", () => {
    /** @scenario "An evaluator service that timed out is recorded as an error and not called again" */
    it("is recorded as an error with the timeout message and sends no further attempt", async () => {
      const timedOut = new EvaluatorExecutionError("Evaluator timed out: 504 Gateway Timeout", {
        meta: { evaluatorType: "custom/test", httpStatus: 504 },
      });
      const deps = buildExecutionDeps({ executionError: timedOut });

      const events = await EvaluationExecutionIntentService.create(deps).handle(firstAttempt());

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "lw.evaluation.reported",
          data: expect.objectContaining({
            status: "error",
            error: evaluatorFailureHintOf("evaluator_timeout"),
          }),
        }),
      );
      expect(deps.retries.retryEvaluation).not.toHaveBeenCalled();
    });
  });
});

describe("an online evaluation whose run key's grants have not landed", () => {
  const pendingGrant = () =>
    new AuthzGrantNotConfirmedError({ retryable: true, retryAfterMs: 8_000 });

  describe("when an attempt fails inside the retry window", () => {
    /** @scenario "An online run whose run key is still waiting for its access is retried, not recorded as an error" */
    it("sends the next attempt after the wait the refusal asked for, recording no result", async () => {
      const deps = buildExecutionDeps({ executionError: pendingGrant() });
      const command = firstAttempt();

      const events = await EvaluationExecutionIntentService.create(deps).handle(command);

      expect(events).toEqual([
        expect.objectContaining({
          type: "lw.evaluation.attempt_failed",
          data: expect.objectContaining({ attempt: 1 }),
        }),
      ]);
      expect(deps.retries.retryEvaluation).toHaveBeenCalledWith({
        data: { ...command.data, attempt: 2, firstAttemptAt: expect.any(Number) },
        delayMs: 8_000,
      });
    });
  });

  describe("when it still fails once the retry window has ended", () => {
    /** @scenario "An online run whose run key is still waiting for its access is retried, not recorded as an error" */
    it("is recorded as an error and sends no further attempt", async () => {
      const deps = buildExecutionDeps({ executionError: pendingGrant() });

      const events = await EvaluationExecutionIntentService.create(deps).handle(
        firstTriedAgo(DEFAULT_RETRY_WINDOW_MS + 1, 9),
      );

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "lw.evaluation.reported",
          data: expect.objectContaining({ status: "error" }),
        }),
      );
      expect(deps.retries.retryEvaluation).not.toHaveBeenCalled();
    });
  });
});
