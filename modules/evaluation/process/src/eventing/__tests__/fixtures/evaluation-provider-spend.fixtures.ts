/**
 * One evaluation-spend lane: usage handed over as an earlier release did, through the pipeline on a
 * memory eventing runtime, whose own outbox worker makes the first attempt; later attempts run on a
 * test clock.
 */
import {
  buildIntentHandlers,
  EventSourcing,
  InMemoryProcessStore,
  OutboxDispatcherService,
  type ProcessManagerDefinition,
  type ProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  gatewayProviderUsageSchema,
  type GatewayProviderUsageResult,
} from "@langwatch/gateway-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { expect, vi } from "vitest";

import { MemoryProviderSpendChannel } from "../../../channels/memory/memory.provider-spend.channel.ts";
import { HandedOffUsageService } from "../../../features/evaluators/services/handed-off-usage.service.ts";
import { buildEvaluationProviderSpendPipeline } from "../../evaluation-provider-spend.pipeline.ts";
import { EVALUATION_PROVIDER_SPEND_PROCESS_NAME } from "../../evaluation-provider-spend.process.ts";

export const PROJECT_ID = "project-1";
export const MODEL = "openai/gpt-5-nano";
export const REQUEST_ID = `evaluation:eval-1:${MODEL}`;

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

function handedOffEntry({ projectId }: { projectId: string }) {
  return gatewayProviderUsageSchema.parse({
    requestId: REQUEST_ID,
    projectId,
    model: MODEL,
    requestType: "evaluation",
    usage: {
      input_tokens: 900,
      output_tokens: 40,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      reasoning_tokens: 0,
    },
    durationMs: 1_200,
    occurredAt: Date.now(),
  });
}

/** Over one memory process store unless a test hands it a real one, under its own project. */
export function handedOffUsage({
  ledgerAnswers,
  store = InMemoryProcessStore.createForTesting(),
  projectId = PROJECT_ID,
}: {
  ledgerAnswers: readonly Answer[];
  store?: ProcessStore;
  projectId?: string;
}) {
  const ledger = MemoryProviderSpendChannel.create({ answer: scripted(ledgerAnswers) });
  const { logger, lines } = createTestLogger();
  const definition = buildEvaluationProviderSpendPipeline({
    ledger: HandedOffUsageService.create({ spend: ledger, logger }),
  });
  const process = definition.processManagers.get(EVALUATION_PROVIDER_SPEND_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no evaluation-spend process manager");
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: store,
  });
  const { commands } = eventing.register(definition);
  const ref = { processName: EVALUATION_PROVIDER_SPEND_PROCESS_NAME, projectId, processKey: REQUEST_ID };
  const messages = () => store.findMessagesByRef({ ref });
  const entry = handedOffEntry({ projectId });
  let stopped: Promise<void> | undefined;

  return {
    ledger,
    lines,
    messages,
    handOver: () =>
      commands.requestEvaluationUsageWrite.send({
        tenantId: projectId,
        occurredAt: entry.occurredAt,
        entry,
      }),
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
    ...outboxClock({ store, process: process.config, ref }),
  };
}

/** Drives the outbox on a test clock once the runtime has stopped: retries and a redrive. */
function outboxClock({
  store,
  process,
  ref,
}: {
  store: ProcessStore;
  process: ProcessManagerDefinition["config"];
  ref: { processName: string; projectId: string; processKey: string };
}) {
  let clock = Date.now();
  return {
    /** Lets every retry come due, just over the longest delay at a time. */
    async drain({ passes = 2 }: { passes?: number } = {}) {
      const outbox = new OutboxDispatcherService({
        store,
        handlers: buildIntentHandlers(process),
        processNames: [EVALUATION_PROVIDER_SPEND_PROCESS_NAME],
        ...(process.outbox?.maxAttempts ? { maxAttempts: process.outbox.maxAttempts } : {}),
        ...(process.outbox?.retryDelayMs ? { retryDelayMs: process.outbox.retryDelayMs } : {}),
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
