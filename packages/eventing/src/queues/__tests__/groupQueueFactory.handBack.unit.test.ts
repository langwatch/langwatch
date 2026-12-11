import { HandBackGroupQueueError } from "@langwatch/group-queue";
import { describe, expect, it } from "vitest";

import { ReplayDeferralError } from "../../projections/replayMarkerCheck.ts";
import {
  UndeclaredQueuedEventTypeError,
  UnroutableQueuedJobError,
} from "../../services/errorHandling.ts";
import { handBackReplayDeferral, handBackUnroutable } from "../groupQueueFactory.ts";

/**
 * Specs: packages/eventing/specs/lane-alias.feature,
 * packages/group-queue/specs/hand-back-unhandled-job.feature,
 * packages/eventing/specs/projection-replay.feature
 */

const failed = (run: () => Promise<void>) =>
  handBackUnroutable({ run }).catch((error: unknown) => error);

describe("handBackUnroutable", () => {
  /** @scenario "An unroutable job reaches the group queue as a hand-back, not a failure" */
  it("turns an unroutable refusal into a hand-back that keeps the cause", async () => {
    const cause = new UnroutableQueuedJobError({
      queueName: "{event-sourcing/jobs}",
      jobPath: "gateway_spend_processing:command:confirmSpend",
      context: {},
    });

    const error = await failed(() => Promise.reject(cause));

    expect(error).toBeInstanceOf(HandBackGroupQueueError);
    expect(error).toMatchObject({ cause });
  });

  /** @scenario "A job whose event type the worker does not declare is handed back too" */
  it("turns an undeclared event type into a hand-back that keeps the cause", async () => {
    const cause = new UndeclaredQueuedEventTypeError({
      eventType: "lw.gateway.spend_confirmed.v2",
      declaredBy: 'pipeline "gateway_spend_processing"',
    });

    const error = await failed(() => Promise.reject(cause));

    expect(error).toBeInstanceOf(HandBackGroupQueueError);
    expect(error).toMatchObject({ cause });
  });

  it("leaves every other failure unchanged", async () => {
    const transient = new Error("connection reset");

    const error = await failed(() => Promise.reject(transient));

    expect(error).toBe(transient);
  });
});

describe("handBackReplayDeferral", () => {
  /** @scenario "A replay deferral goes back to the queue without spending an attempt" */
  it("turns a replay deferral, however wrapped, into a hand-back that keeps the cause", async () => {
    const deferral = new ReplayDeferralError(
      "codingAgentSession",
      "project-1:coding_agent_session:session-1",
      "replay in progress, deferring event covered by the cutoff until it is written",
    );
    const wrapped = new Error("fold batch failed", { cause: deferral });

    const error = await handBackReplayDeferral({ run: () => Promise.reject(wrapped) }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(HandBackGroupQueueError);
    expect(error).toMatchObject({ cause: wrapped });
  });

  it("leaves any other failure to spend its attempt", async () => {
    const failure = new Error("clickhouse down");

    const error = await handBackReplayDeferral({ run: () => Promise.reject(failure) }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBe(failure);
  });
});
