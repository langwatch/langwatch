/**
 * One own-model-spend lane: the usage service, the real hand-off and the pipeline on a memory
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
import { Temporal } from "@langwatch/time";
import { expect, vi } from "vitest";

import { MemoryInstantEvalProviderSpendChannel } from "../../../channels/memory/memory.instant-eval-provider-spend.channel.ts";
import { InstantEvalJudgeOwnModelSpendHandOffService } from "../../../services/instant-eval-judge-own-model-spend-hand-off.service.ts";
import { InstantEvalJudgeOwnModelUsageService } from "../../../services/instant-eval-judge-own-model-usage.service.ts";
import { ownModelUsageWriteRequestSchema } from "../../instant-eval-judge-own-model-spend.events.ts";
import {
  buildInstantEvalJudgeOwnModelSpendPipeline,
  type InstantEvalJudgeOwnModelSpendPipeline,
} from "../../instant-eval-judge-own-model-spend.pipeline.ts";
import { INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME } from "../../instant-eval-judge-own-model-spend.process.ts";

export const PROJECT_ID = "project-1";
export const MODEL = "inception/decisions:mercury-decide";
export const REQUEST_KEY = "evaluation-7";
export const REQUEST_ID = `instant_eval_decision_model:instantevaljudge_${REQUEST_KEY}:${MODEL}`;
const NOW = 1_765_000_000_000;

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
export function ownModelCalls({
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
  const ledger = MemoryInstantEvalProviderSpendChannel.create({ answer: scripted(ledgerAnswers) });
  const { logger, lines } = createTestLogger();
  const handOff = InstantEvalJudgeOwnModelSpendHandOffService.create();
  const usage = InstantEvalJudgeOwnModelUsageService.create({
    spend: ledger,
    handOff,
    logger,
    now: () => Temporal.Instant.fromEpochMilliseconds(NOW),
    mintRequestId: () => "minted-1",
    ...(handOffTimeoutMs ? { handOffTimeoutMs } : {}),
  });
  const definition = buildInstantEvalJudgeOwnModelSpendPipeline({ ledger: usage });
  const process = definition.processManagers.get(INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no own-model-spend process manager");
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: store,
  });
  const registered = eventing.register(definition);
  if (connected) handOff.connect(heldUntil({ commands: registered.commands, sendsAfter }));
  const ref = { processName: INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME, projectId, processKey: REQUEST_ID };
  const messages = () => store.findMessagesByRef({ ref });
  let stopped: Promise<void> | undefined;

  return {
    ledger,
    lines,
    messages,
    classify: () =>
      usage.record({
        projectId,
        model: MODEL,
        providerUsage: { inputTokens: 1_800, outputTokens: 12 },
        startedAt: NOW,
        requestKey: REQUEST_KEY,
      }),
    ...messageDriver({ messages, handOff }),
    /** Stops the runtime, so only the test clock below drives the outbox from here. */
    stop: () => (stopped ??= eventing.close()),
    ...outboxClock({ store, process: process.config, ref }),
  };
}

/** Drives the outbox message: hands it off again, or waits for its first attempt. */
function messageDriver({
  messages,
  handOff,
}: {
  messages: () => ReturnType<ProcessStore["findMessagesByRef"]>;
  handOff: InstantEvalJudgeOwnModelSpendHandOffService;
}) {
  return {
    /** Hands the usage in the outbox message to the real hand-off once more. */
    async handOffAgain() {
      const [message] = await messages();
      if (!message) throw new Error("no own-model-spend message to hand off again");
      const { entry } = ownModelUsageWriteRequestSchema.parse(message.payload);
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
  commands: EventingCommands<InstantEvalJudgeOwnModelSpendPipeline>;
  sendsAfter: Promise<void> | undefined;
}): EventingCommands<InstantEvalJudgeOwnModelSpendPipeline> {
  if (!sendsAfter) return commands;
  const sender = commands.requestOwnModelUsageWrite;
  const held = new Proxy(sender, {
    get: (target, property, receiver) =>
      property === "send"
        ? (...input: Parameters<typeof sender.send>) => sendsAfter.then(() => sender.send(...input))
        : Reflect.get(target, property, receiver),
  });
  return { ...commands, requestOwnModelUsageWrite: held };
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
        processNames: [INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME],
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
