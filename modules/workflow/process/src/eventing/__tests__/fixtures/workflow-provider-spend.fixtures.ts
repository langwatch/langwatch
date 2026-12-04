/** One spend lane under test: the run's door, the module's command and the worker's outbox. */
import {
  buildIntentHandlers,
  buildProcessDefinition,
  createTenantId,
  InMemoryProcessStore,
  OutboxDispatcherService,
  type ProcessStore,
  ProcessManagerService,
} from "@langwatch/eventing";
import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";
import { createTestLogger } from "@langwatch/test-harness";

import type { WorkflowNlpRuntime } from "../../../app/workflow.app.ts";
import { MemoryWorkflowProviderSpendChannel } from "../../../channels/memory/memory.workflow-provider-spend.channel.ts";
import { WorkflowProviderSpendService } from "../../../services/workflow-provider-spend.service.ts";
import { RequestProviderUsageWriteCommand } from "../../workflow-provider-spend.commands.ts";
import { providerUsageWriteRequestSchema } from "../../workflow-provider-spend.events.ts";
import { buildWorkflowProviderSpendPipeline } from "../../workflow-provider-spend.pipeline.ts";
import { WORKFLOW_PROVIDER_SPEND_PROCESS_NAME } from "../../workflow-provider-spend.process.ts";

export const PROJECT_ID = "project-1";
export const REQUEST_ID = "workflow:trace-1:wf-1:llm_call:openai/gpt-5-mini";
const T0 = Date.UTC(2026, 0, 15, 10, 0, 0);

const metrics = {
  prompt_tokens: 1200,
  completion_tokens: 300,
  reasoning_tokens: 100,
  cache_read_input_tokens: 200,
  cache_creation_input_tokens: 0,
  model: "openai/gpt-5-mini",
};
export const answer = { trace_id: "trace-1", nodes: { llm_call: { metrics, duration_ms: 30 } } };
const runBody = { type: "execute_flow", payload: { workflow: { workflow_id: "wf-1" } } };

export type Answer = "throw" | GatewayProviderUsageResult["status"];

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

/** Over one memory process store unless a test hands it a real one, under its own project. */
export function worker({
  ledgerAnswers,
  handOffFails = false,
  store = InMemoryProcessStore.createForTesting(),
  projectId = PROJECT_ID,
  startAt = T0,
}: {
  ledgerAnswers: readonly Answer[];
  handOffFails?: boolean;
  store?: ProcessStore;
  projectId?: string;
  startAt?: number;
}) {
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
  let clock = startAt;

  return {
    ledger,
    lines,
    handedOff,
    store,
    async run() {
      const response = await spend.meteredRuntime(syncRuntime()).dispatch({
        projectId,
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
          projectId,
          processKey: REQUEST_ID,
        },
      });
    },
    redrive() {
      return store.requeueDeadMessages({
        processName: WORKFLOW_PROVIDER_SPEND_PROCESS_NAME,
        projectId,
        processKey: REQUEST_ID,
        now: clock,
      });
    },
  };
}
