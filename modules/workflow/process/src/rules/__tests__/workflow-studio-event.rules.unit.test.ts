/**
 * The frame a failed Studio run writes carries the handled error's code, so the screen shows the
 * registered sentence rather than the generic one.
 * @see specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import { WorkflowRunnerStartingError, type StudioClientEvent } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { studioFailureFrame } from "../workflow-studio-event.rules.ts";

const WORKFLOW = {
  workflow_id: "wf-1",
  spec_version: "1.5",
  name: "Test",
  icon: "x",
  description: "x",
  version: "1.0",
  nodes: [],
  edges: [],
  state: { execution: { status: "idle" as const } },
};

const WHOLE_RUN: StudioClientEvent = {
  type: "execute_flow",
  payload: { trace_id: "trace-1", workflow: WORKFLOW },
};

const ONE_BLOCK: StudioClientEvent = {
  type: "execute_component",
  payload: { trace_id: "trace-1", node_id: "llm-1", workflow: WORKFLOW, inputs: {} },
};

describe("studioFailureFrame", () => {
  /** @scenario "A Studio run that meets a starting runner tells the person to try again" */
  it("names the handled error's code on a whole-run error frame", () => {
    const frame = studioFailureFrame({
      error: new WorkflowRunnerStartingError(),
      message: WHOLE_RUN,
      finishedAtMs: 1,
    });

    expect(frame).toMatchObject({
      type: "error",
      payload: { error_type: "workflow_runner_starting" },
    });
  });

  it("names it on a block's error state too", () => {
    const frame = studioFailureFrame({
      error: new WorkflowRunnerStartingError(),
      message: ONE_BLOCK,
      finishedAtMs: 1,
    });

    expect(frame).toMatchObject({
      type: "component_state_change",
      payload: { execution_state: { error_type: "workflow_runner_starting" } },
    });
  });

  it("names no code for an unhandled error", () => {
    const frame = studioFailureFrame({
      error: new Error("boom"),
      message: WHOLE_RUN,
      finishedAtMs: 1,
    });

    expect(frame).toEqual({ type: "error", payload: { message: "boom" } });
  });
});
