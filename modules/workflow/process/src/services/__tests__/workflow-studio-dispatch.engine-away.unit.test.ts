/**
 * The engine can go away under a run: a run it never received is sent again, and one it took is
 * not, since sending it twice could run the member's code and pay the model twice.
 * @see modules/workflow/specs/studio-lambda-stream.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { StudioClientEvent, StudioServerEvent } from "@langwatch/workflow-contract";
import { parseStudioWorkflow } from "@langwatch/workflow-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowStudioStream } from "../../channels/nlp-lambda.channel.ts";
import { WorkflowStudioDispatchService } from "../workflow-studio-dispatch.service.ts";

const cell: Extract<StudioClientEvent, { type: "execute_component" }> = {
  type: "execute_component",
  payload: {
    trace_id: "trace-1",
    node_id: "node-1",
    inputs: {},
    workflow: parseStudioWorkflow({
      workflow_id: "wf-1",
      spec_version: "1.4",
      name: "row",
      icon: "x",
      description: "x",
      version: "1.0",
      nodes: [],
      edges: [],
      state: {},
    }),
  },
};

const stateOf = (status: "running" | "success") => ({
  type: "component_state_change",
  payload: { component_id: "node-1", execution_state: { status } },
});
const encoded = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);

/** A stream that sends `events`, then closes, or breaks as `fetch` breaks one. */
function readerOf(events: readonly unknown[], broken?: Error) {
  const chunks = events.map(encoded);
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next) controller.enqueue(next);
      else if (broken) controller.error(broken);
      else controller.close();
    },
  }).getReader();
}

const refused = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
  });

const serviceOver = (open: WorkflowStudioStream["open"]) =>
  WorkflowStudioDispatchService.create({
    stream: { open },
    modelProviders: createApiFixture<ModelProviderApi>({ getForProject: async () => ({}) }),
  });

/** Runs the cell over an engine and answers what its caller saw a minute later. */
async function dispatched(
  open: WorkflowStudioStream["open"],
  isAborted?: () => Promise<boolean>,
  waitForEngine?: boolean,
): Promise<{ events: StudioServerEvent[]; failure: unknown }> {
  const events: StudioServerEvent[] = [];
  const running = serviceOver(open)
    .postEvent({
      projectId: "project-1",
      event: cell,
      onEvent: (event) => events.push(event),
      ...(isAborted ? { isAborted } : {}),
      ...(waitForEngine === undefined ? {} : { waitForEngine }),
    })
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(60_000);
  return { events, failure: await running };
}

describe("given an engine that goes away under a studio run", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** @scenario "A run the engine never received is sent again until the engine is back" */
  it("sends a refused run again and delivers its events once", async () => {
    const open = vi
      .fn<WorkflowStudioStream["open"]>()
      .mockRejectedValueOnce(refused())
      .mockRejectedValueOnce(refused())
      .mockResolvedValue(readerOf([stateOf("success"), { type: "done" }]));

    const { events, failure } = await dispatched(open);

    expect(failure).toBeUndefined();
    expect(open).toHaveBeenCalledTimes(3);
    expect(events.map(({ type }) => type)).toEqual(["component_state_change", "done"]);
  });

  /** @scenario "A run the engine never received is sent again until the engine is back" */
  it("does not send a run again once it was stopped", async () => {
    let stopped = false;
    const open = vi.fn<WorkflowStudioStream["open"]>(async () => {
      stopped = true;
      throw refused();
    });

    const { events, failure } = await dispatched(open, async () => stopped);

    expect(failure).toBeUndefined();
    expect(open).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
  });

  /** @scenario "A run whose engine stays away fails as a named workflow failure" */
  it("fails by its code once every attempt was refused", async () => {
    const open = vi.fn<WorkflowStudioStream["open"]>().mockRejectedValue(refused());

    const { failure } = await dispatched(open);

    expect(open).toHaveBeenCalledTimes(8);
    expect(failure).toMatchObject({ code: "workflow_execution_failed" });
  });

  /** @scenario "A prompt run in the playground does not wait for an engine that is away" */
  it("fails after one refusal when its caller does not wait for the engine", async () => {
    const open = vi.fn<WorkflowStudioStream["open"]>().mockRejectedValue(refused());

    const { failure } = await dispatched(open, undefined, false);

    expect(open).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ code: "workflow_execution_failed" });
  });

  /** @scenario "Once one run waited in vain, the next ones fail at once" */
  it("sends the next runs once each for a while, and waits again once the engine answered", async () => {
    const open = vi.fn<WorkflowStudioStream["open"]>().mockRejectedValue(refused());
    const service = serviceOver(open);
    const attemptsWithin = async (ms: number) => {
      const before = open.mock.calls.length;
      const running = service
        .postEvent({ projectId: "project-1", event: cell, onEvent: () => undefined })
        .catch(() => undefined);
      await vi.advanceTimersByTimeAsync(ms);
      await running;
      return open.mock.calls.length - before;
    };

    expect(await attemptsWithin(32_000)).toBe(8);
    expect(await attemptsWithin(0)).toBe(1);
    open.mockResolvedValueOnce(readerOf([stateOf("success"), { type: "done" }]));
    expect(await attemptsWithin(0)).toBe(1);
    expect(await attemptsWithin(32_000)).toBe(8);
  });

  /** @scenario "A liveness probe does not wait for an engine that is away" */
  it("sends a liveness probe once", async () => {
    const open = vi.fn<WorkflowStudioStream["open"]>().mockRejectedValue(refused());

    await expect(
      serviceOver(open).postEvent({
        projectId: "project-1",
        event: { type: "is_alive", payload: {} },
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "workflow_execution_failed" });

    expect(open).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A run a person started from a page does not wait for an engine that is away" */
  it("sends a component a person tries out once", async () => {
    const open = vi.fn<WorkflowStudioStream["open"]>().mockRejectedValue(refused());

    await expect(
      serviceOver(open).executeComponent({
        projectId: "project-1",
        traceId: "trace-1",
        nodeId: "node-1",
        inputs: {},
        workflow: cell.payload.workflow,
        origin: "workflow",
      }),
    ).rejects.toMatchObject({ code: "workflow_execution_failed" });

    expect(open).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A run the engine could not start says why in the engine's words" */
  it("gives the node the engine's own error, not a lost connection", async () => {
    const open = vi.fn<WorkflowStudioStream["open"]>(async () =>
      readerOf([{ type: "error", payload: { message: "The graph has a cycle" } }]),
    );

    const { events, failure } = await dispatched(open);

    expect(failure).toBeUndefined();
    expect(events).toMatchObject([
      { type: "error", payload: { message: "The graph has a cycle" } },
      {
        type: "component_state_change",
        payload: {
          component_id: "node-1",
          execution_state: { status: "error", error: "The graph has a cycle" },
        },
      },
    ]);
  });

  /** @scenario "A run whose connection is lost while it runs is not sent again and says so plainly" */
  it.each([
    ["breaks", new TypeError("terminated")],
    ["closes without a result", undefined],
  ])("fails the node in plain words when the stream %s", async (_how, broken) => {
    const open = vi.fn<WorkflowStudioStream["open"]>(async () =>
      readerOf([stateOf("running")], broken),
    );

    const { events, failure } = await dispatched(open);

    expect(failure).toBeUndefined();
    expect(open).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({
      type: "component_state_change",
      payload: {
        component_id: "node-1",
        execution_state: {
          status: "error",
          error: expect.stringMatching(/^The connection was lost .* Run it again/),
        },
      },
    });
  });

  it("fails by its code, sent once, when the connection breaks before the answer", async () => {
    const reset = new TypeError("fetch failed", {
      cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
    });
    const open = vi.fn<WorkflowStudioStream["open"]>().mockRejectedValue(reset);

    const { failure } = await dispatched(open);

    expect(open).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ code: "workflow_execution_failed" });
  });
});
