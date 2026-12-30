/**
 * @vitest-environment node
 * A scenario turn that meets its project's runner still starting waits for it, so a queued or
 * scheduled run is not saved as failed. specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import {
  WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS,
  WorkflowRunnerStartingError,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import type { WorkflowNlpRuntime } from "../../app/workflow.app.ts";
import { WorkflowExecuteSyncRelayService } from "../workflow-execute-sync-relay.service.ts";

const EVENT = { type: "execute_flow", payload: {} } as never;

function engineAnswer() {
  return {
    ok: true,
    status: 200,
    statusText: "",
    json: async () => ({ status: "success" }) as unknown,
    text: async () => JSON.stringify({ status: "success" }),
  };
}

function relayOver({ startingFor, dispatchMs = 0 }: { startingFor: number; dispatchMs?: number }) {
  const waits: number[] = [];
  const clock = { ms: 0 };
  let calls = 0;
  const dispatch: WorkflowNlpRuntime["dispatch"] = () => {
    calls += 1;
    clock.ms += dispatchMs;
    if (calls <= startingFor) return Promise.reject(new WorkflowRunnerStartingError());
    return Promise.resolve(engineAnswer());
  };
  const relay = WorkflowExecuteSyncRelayService.create({
    runtime: { dispatch },
    turnCeilingMs: 900_000,
    wait: (ms) => {
      waits.push(ms);
      clock.ms += ms;
      return Promise.resolve();
    },
    now: () => clock.ms,
  });
  return { relay, waits, clock, calls: () => calls };
}

describe("given a scenario turn whose project's runner is still starting", () => {
  /** @scenario "A queued scenario run that meets a starting runner waits for it" */
  it("waits and answers the engine once the runner is up", async () => {
    const { relay, waits } = relayOver({ startingFor: 3 });

    const answer = await relay.relay({
      projectId: "project_1",
      event: EVENT,
      signal: new AbortController().signal,
    });

    expect(answer.status).toBe(200);
    expect(waits).toEqual(Array(3).fill(WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS));
  });

  it("answers that the runner is still starting once a few minutes have passed", async () => {
    const { relay, waits } = relayOver({ startingFor: 1_000 });

    await expect(
      relay.relay({ projectId: "project_1", event: EVENT, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "workflow_runner_starting" });
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(180_000);
  });

  it("counts the time each refused dispatch takes towards the three minutes", async () => {
    const { relay, clock } = relayOver({ startingFor: 1_000, dispatchMs: 15_000 });

    await expect(
      relay.relay({ projectId: "project_1", event: EVENT, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: "workflow_runner_starting" });
    expect(clock.ms).toBeLessThanOrEqual(180_000 + 15_000);
  });

  it("stops waiting when the child goes away", async () => {
    const controller = new AbortController();
    controller.abort();
    const { relay, calls } = relayOver({ startingFor: 1_000 });

    await expect(
      relay.relay({ projectId: "project_1", event: EVENT, signal: controller.signal }),
    ).rejects.toMatchObject({ code: "workflow_runner_starting" });
    expect(calls()).toBe(1);
  });
});
