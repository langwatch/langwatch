/**
 * One spend lane: the run's door, the real hand-off and the pipeline on a memory eventing runtime,
 * whose own outbox worker makes each first attempt; later attempts run on a test clock.
 */
import {
  buildIntentHandlers,
  EventSourcing,
  InMemoryProcessStore,
  OutboxDispatcherService,
  type ProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { expect, vi } from "vitest";

import type { WorkflowNlpRuntime } from "../../../app/workflow.app.ts";
import { MemoryWorkflowProviderSpendChannel } from "../../../channels/memory/memory.workflow-provider-spend.channel.ts";
import { WorkflowProviderSpendHandOffService } from "../../../services/workflow-provider-spend-hand-off.service.ts";
import { WorkflowProviderSpendService } from "../../../services/workflow-provider-spend.service.ts";
import { buildWorkflowProviderSpendPipeline } from "../../workflow-provider-spend.pipeline.ts";
import { WORKFLOW_PROVIDER_SPEND_PROCESS_NAME } from "../../workflow-provider-spend.process.ts";

export const PROJECT_ID = "project-1";
export const REQUEST_ID = "workflow:trace-1:wf-1:llm_call:openai/gpt-5-mini";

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
  connected = true,
  store = InMemoryProcessStore.createForTesting(),
  projectId = PROJECT_ID,
}: {
  ledgerAnswers: readonly Answer[];
  /** False leaves the hand-off unbound, so it refuses as before its pipeline registers. */
  connected?: boolean;
  store?: ProcessStore;
  projectId?: string;
}) {
  const ledger = MemoryWorkflowProviderSpendChannel.create({ answer: scripted(ledgerAnswers) });
  const { logger, lines } = createTestLogger();
  const handOff = WorkflowProviderSpendHandOffService.create();
  const handedOff: GatewayProviderUsage[] = [];
  const spend = WorkflowProviderSpendService.create({
    spend: ledger,
    // Passes through to the real hand-off, keeping what the run asked it for.
    handOff: {
      requestWrite: (input) => {
        handedOff.push(input.entry);
        return handOff.requestWrite(input);
      },
    },
    logger,
  });
  const definition = buildWorkflowProviderSpendPipeline({ ledger: spend });
  const process = definition.processManagers.get(WORKFLOW_PROVIDER_SPEND_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no provider-spend process manager");
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: store,
  });
  const registered = eventing.register(definition);
  if (connected) handOff.connect(registered.commands);
  const ref = { processName: WORKFLOW_PROVIDER_SPEND_PROCESS_NAME, projectId, processKey: REQUEST_ID };
  const messages = () => store.findMessagesByRef({ ref });
  let clock = Date.now();
  let stopped: Promise<void> | undefined;

  return {
    ledger,
    lines,
    handedOff,
    handOff,
    messages,
    async run() {
      const response = await spend.meteredRuntime(syncRuntime()).dispatch({
        projectId,
        body: runBody,
        origin: "workflow",
      });
      return response.json();
    },
    /** Hands every usage the run handed off to the real hand-off once more. */
    async handOffAgain() {
      for (const entry of handedOff) await handOff.requestWrite({ entry });
    },
    /** Waits for the runtime's outbox worker to make the message's first attempt. */
    async firstAttempt() {
      await vi.waitFor(async () => {
        const [message] = await messages();
        expect(message?.attempts ?? 0).toBeGreaterThan(0);
        expect(message?.leaseToken ?? null).toBeNull();
      });
      return (await messages())[0];
    },
    /** Stops the runtime, so only the test clock below drives the outbox from here. */
    stop: () => (stopped ??= eventing.close()),
    /** Lets every retry come due, just over the longest delay at a time. */
    async drain({ passes = 2 }: { passes?: number } = {}) {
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
      for (let pass = 0; pass < passes; pass++) {
        clock += 31 * 60 * 1000;
        await outbox.runOnce({ now: clock, limit: 50 });
      }
    },
    redrive() {
      return store.requeueDeadMessages({ ...ref, now: clock });
    },
  };
}
