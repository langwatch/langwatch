/**
 * A workflow node's usage the ledger did not take is handed to the worker, retried through the
 * outbox over one memory process store, and recorded once or left dead; never dropped.
 * Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import {
  buildIntentHandlers,
  buildProcessDefinition,
  createTenantId,
  InMemoryProcessStore,
  OutboxDispatcherService,
  ProcessManagerService,
} from "@langwatch/eventing";
import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import type { WorkflowNlpRuntime } from "../../app/workflow.app.ts";
import { MemoryWorkflowProviderSpendChannel } from "../../channels/memory/memory.workflow-provider-spend.channel.ts";
import { WorkflowProviderSpendService } from "../../services/workflow-provider-spend.service.ts";
import { RequestProviderUsageWriteCommand } from "../workflow-provider-spend.commands.ts";
import { providerUsageWriteRequestSchema } from "../workflow-provider-spend.events.ts";
import { buildWorkflowProviderSpendPipeline } from "../workflow-provider-spend.pipeline.ts";
import {
  WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS,
  WORKFLOW_PROVIDER_SPEND_PROCESS_NAME,
  workflowProviderSpendRetryDelayMs,
} from "../workflow-provider-spend.process.ts";

const PROJECT_ID = "project-1";
const REQUEST_ID = "workflow:trace-1:wf-1:llm_call:openai/gpt-5-mini";
const T0 = Date.UTC(2026, 0, 15, 10, 0, 0);

const metrics = {
  prompt_tokens: 1200,
  completion_tokens: 300,
  reasoning_tokens: 100,
  cache_read_input_tokens: 200,
  cache_creation_input_tokens: 0,
  model: "openai/gpt-5-mini",
};
const answer = { trace_id: "trace-1", nodes: { llm_call: { metrics, duration_ms: 30 } } };
const runBody = { type: "execute_flow", payload: { workflow: { workflow_id: "wf-1" } } };

type Answer = "throw" | GatewayProviderUsageResult["status"];

/** The ledger's answers in order; the last one repeats. */
function scripted(answers: readonly Answer[]): () => Promise<GatewayProviderUsageResult> {
  let call = 0;
  return () => {
    const next = answers[Math.min(call++, answers.length - 1)] ?? "recorded";
    return next === "throw"
      ? Promise.reject(new Error("timed out fetching a new connection from the pool"))
      : Promise.resolve({ status: next });
  };
}

function syncRuntime(): WorkflowNlpRuntime {
  const text = JSON.stringify(answer);
  return {
    dispatch: async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => JSON.parse(text) as unknown,
      text: async () => text,
    }),
  };
}

/** The run's door, the module's own command and the worker's outbox, over one memory store. */
function worker({
  ledgerAnswers,
  handOffFails = false,
}: {
  ledgerAnswers: readonly Answer[];
  handOffFails?: boolean;
}) {
  const store = InMemoryProcessStore.createForTesting();
  const ledger = MemoryWorkflowProviderSpendChannel.create({ answer: scripted(ledgerAnswers) });
  const { logger, lines } = createTestLogger();
  const handedOff: { entry: GatewayProviderUsage }[] = [];
  const spend = WorkflowProviderSpendService.create({
    spend: ledger,
    handOff: {
      requestWrite: (request) => {
        if (handOffFails) return Promise.reject(new Error("queue unavailable"));
        handedOff.push(request);
        return Promise.resolve();
      },
    },
    logger,
  });
  const pipeline = buildWorkflowProviderSpendPipeline({ ledger: spend });
  const process = pipeline.processManagers.get(WORKFLOW_PROVIDER_SPEND_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no provider-spend process manager");
  const manager = new ProcessManagerService({
    definition: buildProcessDefinition(process.config),
    store,
  });
  const outbox = new OutboxDispatcherService({
    store,
    handlers: buildIntentHandlers(process.config),
    processNames: [WORKFLOW_PROVIDER_SPEND_PROCESS_NAME],
    ...(process.config.outbox?.maxAttempts
      ? { maxAttempts: process.config.outbox.maxAttempts }
      : {}),
    ...(process.config.outbox?.retryDelayMs
      ? { retryDelayMs: process.config.outbox.retryDelayMs }
      : {}),
  });
  let clock = T0;

  return {
    ledger,
    lines,
    handedOff,
    store,
    async run() {
      const response = await spend.meteredRuntime(syncRuntime()).dispatch({
        projectId: PROJECT_ID,
        body: runBody,
        origin: "workflow",
      });
      return response.json();
    },
    /** The worker takes each hand-off as the queue would: command, append, process manager. */
    async deliverHandOffs() {
      for (const handed of handedOff) {
        // The sender parses what it queues, as WorkflowProviderSpendHandOff does.
        const request = providerUsageWriteRequestSchema.parse(handed);
        const [event] = await new RequestProviderUsageWriteCommand().handle({
          tenantId: createTenantId(request.entry.projectId),
          aggregateId: request.entry.requestId,
          type: "lw.workflow.provider_usage.request_write",
          data: {
            ...request,
            tenantId: request.entry.projectId,
            occurredAt: request.entry.occurredAt,
          },
        });
        if (!event) throw new Error("the command appended no event");
        await manager.handleEvent({
          envelope: {
            eventId: event.idempotencyKey ?? event.id,
            eventType: event.type,
            occurredAt: event.occurredAt,
            tenantId: request.entry.projectId,
            projectId: request.entry.projectId,
            processKey: event.aggregateId,
            payload: event.data,
          },
          now: clock,
        });
      }
    },
    /** Lets every retry come due, just over the longest delay at a time. */
    async drain({ passes = 2 }: { passes?: number } = {}) {
      for (let pass = 0; pass < passes; pass++) {
        clock += 31 * 60 * 1000;
        await outbox.runOnce({ now: clock, limit: 50 });
      }
    },
    messages() {
      return store.findMessagesByRef({
        ref: {
          processName: WORKFLOW_PROVIDER_SPEND_PROCESS_NAME,
          projectId: PROJECT_ID,
          processKey: REQUEST_ID,
        },
      });
    },
    redrive() {
      return store.requeueDeadMessages({
        processName: WORKFLOW_PROVIDER_SPEND_PROCESS_NAME,
        projectId: PROJECT_ID,
        processKey: REQUEST_ID,
        now: clock,
      });
    },
  };
}

describe("given a workflow node's usage whose first ledger write fails", () => {
  /** @scenario "A ledger write that fails once is retried and recorded exactly once" */
  it("returns the run's answer unchanged and hands the usage to the worker by its request id", async () => {
    const lane = worker({ ledgerAnswers: ["throw", "recorded"] });

    expect(await lane.run()).toEqual(answer);

    expect(lane.handedOff).toEqual([
      { entry: expect.objectContaining({ requestId: REQUEST_ID, projectId: PROJECT_ID }) },
    ]);
  });

  /** @scenario "A ledger write that fails once is retried and recorded exactly once" */
  it("writes it to the ledger on the worker's retry, once however often the hand-off arrives", async () => {
    const lane = worker({ ledgerAnswers: ["throw", "recorded"] });
    await lane.run();

    await lane.deliverHandOffs();
    await lane.deliverHandOffs();
    await lane.drain();

    expect(lane.ledger.recorded.map((entry) => entry.requestId)).toEqual([REQUEST_ID, REQUEST_ID]);
    expect(lane.ledger.recorded[1]).toMatchObject(lane.ledger.recorded[0] ?? {});
    const messages = await lane.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a project the gateway cannot attribute to a team", () => {
  /** @scenario "Usage for a project with no team to bill is logged once, not retried" */
  it("hands nothing to the worker and logs the usage once with every figure", async () => {
    const lane = worker({ ledgerAnswers: ["unattributed"] });

    expect(await lane.run()).toEqual(answer);

    expect(lane.handedOff).toEqual([]);
    expect(lane.ledger.recorded).toHaveLength(1);
    const logged = lane.lines.filter(
      (line) => line.msg === "workflow provider usage not written to the ledger",
    );
    expect(logged).toEqual([
      expect.objectContaining({
        requestId: REQUEST_ID,
        projectId: PROJECT_ID,
        status: "unattributed",
        usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
      }),
    ]);
  });

  /** @scenario "Usage for a project with no team to bill is logged once, not retried" */
  it("ends a handed-off write the gateway cannot attribute without retrying it", async () => {
    const lane = worker({ ledgerAnswers: ["throw", "unattributed"] });
    await lane.run();
    await lane.deliverHandOffs();

    await lane.drain();

    const messages = await lane.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
    expect(lane.ledger.recorded).toHaveLength(2);
  });
});

describe("given a workflow node's usage whose every ledger write fails", () => {
  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("keeps retrying for over six hours before it gives up", () => {
    const delays = Array.from({ length: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS - 1 }, (_, index) =>
      workflowProviderSpendRetryDelayMs({ attempt: index + 1 }),
    );
    const spanSeconds = delays.reduce((sum, delay) => sum + delay, 0) / 1000;

    expect(WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS).toBe(21);
    expect(Math.max(...delays)).toBe(30 * 60 * 1000);
    expect(spanSeconds).toBe(6 * 3600 + 12 * 60 + 35);
  });

  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("ends dead in the outbox with every figure once the retries run out", async () => {
    const lane = worker({ ledgerAnswers: ["throw"] });
    await lane.run();
    await lane.deliverHandOffs();

    await lane.drain({ passes: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS + 2 });

    const [message, ...rest] = await lane.messages();
    expect(rest).toEqual([]);
    expect(message).toMatchObject({
      status: "dead",
      attempts: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS,
      payload: {
        entry: {
          requestId: REQUEST_ID,
          projectId: PROJECT_ID,
          model: "openai/gpt-5-mini",
          usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
        },
      },
    });
    expect(lane.ledger.recorded).toHaveLength(1 + WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS);
  });

  /** @scenario "A ledger write that keeps failing ends dead in the outbox, not dropped" */
  it("is written once an operator redrives it after the ledger is back", async () => {
    const lane = worker({
      ledgerAnswers: [
        ...Array<Answer>(1 + WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS).fill("throw"),
        "recorded",
      ],
    });
    await lane.run();
    await lane.deliverHandOffs();
    await lane.drain({ passes: WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS + 2 });

    expect(await lane.redrive()).toBe(1);
    await lane.drain();

    const messages = await lane.messages();
    expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
  });
});

describe("given a deployment whose gateway has no spend pipeline", () => {
  /** @scenario "A deployment with no spend ledger hands nothing to the worker" */
  it("hands nothing to the worker", async () => {
    const lane = worker({ ledgerAnswers: ["unavailable"] });

    await lane.run();

    expect(lane.handedOff).toEqual([]);
  });
});

describe("given a ledger write that fails and a hand-off that fails too", () => {
  /** @scenario "Usage the hand-off cannot take either is logged with every figure" */
  it("returns the run's answer and logs the usage as not written, with every figure", async () => {
    const lane = worker({ ledgerAnswers: ["throw"], handOffFails: true });

    expect(await lane.run()).toEqual(answer);

    expect(
      lane.lines.findLine("error", "workflow provider usage not written to the ledger"),
    ).toMatchObject({
      requestId: REQUEST_ID,
      projectId: PROJECT_ID,
      model: "openai/gpt-5-mini",
      usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
    });
  });
});
