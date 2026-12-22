/**
 * One evaluation-spend lane: a langevals evaluator, the real hand-off and the pipeline on a memory
 * eventing runtime, whose own outbox worker makes each first attempt; later attempts run on a test
 * clock.
 */
import {
  buildIntentHandlers,
  type EventingCommands,
  EventSourcing,
  InMemoryProcessStore,
  OutboxDispatcherService,
  type ProcessManagerDefinition,
  type ProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { GatewayProviderUsageResult } from "@langwatch/gateway-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { expect, vi } from "vitest";

import { MemoryProviderSpendChannel } from "../../../channels/memory/memory.provider-spend.channel.ts";
import { LangevalsEvaluatorService } from "../../../features/evaluators/services/langevals-evaluator.service.ts";
import { LangevalsProviderSpendHandOffService } from "../../../features/evaluators/services/langevals-provider-spend-hand-off.service.ts";
import { LangevalsProviderSpendService } from "../../../features/evaluators/services/langevals-provider-spend.service.ts";
import { evaluationUsageWriteRequestSchema } from "../../evaluation-provider-spend.events.ts";
import {
  buildEvaluationProviderSpendPipeline,
  type EvaluationProviderSpendPipeline,
} from "../../evaluation-provider-spend.pipeline.ts";
import { EVALUATION_PROVIDER_SPEND_PROCESS_NAME } from "../../evaluation-provider-spend.process.ts";

export const PROJECT_ID = "project-1";
export const IDEMPOTENCY_KEY = "eval-1";
export const MODEL = "openai/gpt-5-nano";
export const REQUEST_ID = `evaluation:${IDEMPOTENCY_KEY}:${MODEL}`;

const LANGEVALS_ANSWER = [
  {
    status: "processed",
    score: 1,
    passed: true,
    usage: [
      {
        model: MODEL,
        input_tokens: 900,
        output_tokens: 40,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_tokens: 0,
      },
    ],
  },
];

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

/** Over one memory process store unless a test hands it a real one, under its own project. */
export function evaluationCalls({
  ledgerAnswers,
  connected = true,
  store = InMemoryProcessStore.createForTesting(),
  projectId = PROJECT_ID,
  sendsAfter,
  handOffTimeoutMs,
}: {
  ledgerAnswers: readonly Answer[];
  /** False leaves the hand-off unbound, so it refuses as before its pipeline registers. */
  connected?: boolean;
  store?: ProcessStore;
  projectId?: string;
  /** Holds the real sender's send until this settles: a hand-off slower than the call waits. */
  sendsAfter?: Promise<void>;
  handOffTimeoutMs?: number;
}) {
  const ledger = MemoryProviderSpendChannel.create({ answer: scripted(ledgerAnswers) });
  const { logger, lines } = createTestLogger();
  const handOff = LangevalsProviderSpendHandOffService.create();
  const spend = LangevalsProviderSpendService.create({
    spend: ledger,
    handOff,
    logger,
    ...(handOffTimeoutMs ? { handOffTimeoutMs } : {}),
  });
  const definition = buildEvaluationProviderSpendPipeline({ ledger: spend });
  const process = definition.processManagers.get(EVALUATION_PROVIDER_SPEND_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no evaluation-spend process manager");
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: store,
  });
  const registered = eventing.register(definition);
  if (connected) handOff.connect(heldUntil({ commands: registered.commands, sendsAfter }));
  const ref = { processName: EVALUATION_PROVIDER_SPEND_PROCESS_NAME, projectId, processKey: REQUEST_ID };
  const messages = () => store.findMessagesByRef({ ref });
  const evaluator = evaluatorOver({ spend });
  let stopped: Promise<void> | undefined;

  return {
    ledger,
    lines,
    messages,
    evaluate: () =>
      evaluator.evaluate({
        evaluatorType: "langevals/llm_boolean",
        data: {},
        settings: {},
        env: {},
        projectId,
        idempotencyKey: IDEMPOTENCY_KEY,
      }),
    ...messageDriver({ messages, handOff }),
    /** Stops the runtime, so only the test clock below drives the outbox from here. */
    stop: () => (stopped ??= eventing.close()),
    ...outboxClock({ store, process: process.config, ref }),
  };
}

/** The evaluator under test, answered by langevals with one verdict and its model usage. */
function evaluatorOver({ spend }: { spend: LangevalsProviderSpendService }) {
  return LangevalsEvaluatorService.create({
    config: { endpoint: "https://langevals.example", maxRetries: 0, timeoutMs: 5_000 },
    langevals: { post: async () => Response.json(LANGEVALS_ANSWER) },
    staging: {
      stage: async () => {
        throw new Error("nothing is parked in this test");
      },
    },
    spend,
  });
}

/** Drives the outbox message: hands it off again, or waits for its first attempt. */
function messageDriver({
  messages,
  handOff,
}: {
  messages: () => ReturnType<ProcessStore["findMessagesByRef"]>;
  handOff: LangevalsProviderSpendHandOffService;
}) {
  return {
    /** Hands the usage in the outbox message to the real hand-off once more. */
    async handOffAgain() {
      const [message] = await messages();
      if (!message) throw new Error("no evaluation-spend message to hand off again");
      const { entry } = evaluationUsageWriteRequestSchema.parse(message.payload);
      await handOff.requestWrite({ entry });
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
  };
}

/** The registered senders, whose usage send waits for `sendsAfter` before it sends. */
function heldUntil({
  commands,
  sendsAfter,
}: {
  commands: EventingCommands<EvaluationProviderSpendPipeline>;
  sendsAfter: Promise<void> | undefined;
}): EventingCommands<EvaluationProviderSpendPipeline> {
  if (!sendsAfter) return commands;
  const sender = commands.requestEvaluationUsageWrite;
  const held = new Proxy(sender, {
    get: (target, property, receiver) =>
      property === "send"
        ? (...input: Parameters<typeof sender.send>) => sendsAfter.then(() => sender.send(...input))
        : Reflect.get(target, property, receiver),
  });
  return { ...commands, requestEvaluationUsageWrite: held };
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
