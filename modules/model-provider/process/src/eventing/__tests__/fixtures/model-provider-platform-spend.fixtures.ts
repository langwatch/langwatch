/**
 * One platform-spend lane: a metered model, the real hand-off and the pipeline on a memory eventing
 * runtime, whose own outbox worker makes each first attempt; later attempts run on a test clock.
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
import { generateText, streamText } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { expect, vi } from "vitest";

import { MemoryModelProviderSpendChannel } from "../../../channels/memory/memory.model-provider-spend.channel.ts";
import { ModelProviderPlatformSpendHandOffService } from "../../../services/model-provider-platform-spend-hand-off.service.ts";
import { ModelProviderUsageMeteringService } from "../../../services/model-provider-usage-metering.service.ts";
import { platformUsageWriteRequestSchema } from "../../model-provider-platform-spend.events.ts";
import {
  buildModelProviderPlatformSpendPipeline,
  type ModelProviderPlatformSpendPipeline,
} from "../../model-provider-platform-spend.pipeline.ts";
import { MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME } from "../../model-provider-platform-spend.process.ts";

export const PROJECT_ID = "project-1";
export const FEATURE_KEY = "langy.conversation_title";
export const RESPONSE_ID = "chatcmpl-1";
export const REQUEST_ID = `platform:${FEATURE_KEY}:${RESPONSE_ID}`;
export const MODEL = "openai/gpt-5-mini";
export const ANSWER = "A made-up title";

const USAGE = {
  inputTokens: { total: 1_200, noCache: 1_000, cacheRead: 200, cacheWrite: 0 },
  outputTokens: { total: 80, text: 70, reasoning: 10 },
};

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

function answering(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text: ANSWER }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: USAGE,
      warnings: [],
      response: { id: RESPONSE_ID },
    }),
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "response-metadata", id: RESPONSE_ID },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: ANSWER },
          { type: "text-end", id: "t" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE },
        ],
      }),
    }),
  });
}

/** Over one memory process store unless a test hands it a real one, under its own project. */
export function platformCalls({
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
  const ledger = MemoryModelProviderSpendChannel.create({ answer: scripted(ledgerAnswers) });
  const { logger, lines } = createTestLogger();
  const handOff = ModelProviderPlatformSpendHandOffService.create();
  const metering = ModelProviderUsageMeteringService.create({
    spend: ledger,
    handOff,
    logger,
    ...(handOffTimeoutMs ? { handOffTimeoutMs } : {}),
  });
  const definition = buildModelProviderPlatformSpendPipeline({ ledger: metering });
  const process = definition.processManagers.get(MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no platform-spend process manager");
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: store,
  });
  const registered = eventing.register(definition);
  if (connected) handOff.connect(heldUntil({ commands: registered.commands, sendsAfter }));
  const ref = {
    processName: MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME,
    projectId,
    processKey: REQUEST_ID,
  };
  const messages = () => store.findMessagesByRef({ ref });
  const model = () =>
    metering.metered(answering(), {
      projectId,
      model: MODEL,
      modelProviderId: "mp_openai",
      featureKey: FEATURE_KEY,
    });
  let stopped: Promise<void> | undefined;

  return {
    ledger,
    lines,
    messages,
    async generate() {
      const { text } = await generateText({ model: model(), prompt: "name this conversation" });
      return text;
    },
    async stream() {
      return streamText({ model: model(), prompt: "name this conversation" }).text;
    },
    /** Hands the usage in the outbox message to the real hand-off once more. */
    async handOffAgain() {
      const [message] = await messages();
      if (!message) throw new Error("no platform-spend message to hand off again");
      const { entry } = platformUsageWriteRequestSchema.parse(message.payload);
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
    /** Stops the runtime, so only the test clock below drives the outbox from here. */
    stop: () => (stopped ??= eventing.close()),
    ...outboxClock({ store, process: process.config, ref }),
  };
}

/** The registered senders, whose platform-usage send waits for `sendsAfter` before it sends. */
function heldUntil({
  commands,
  sendsAfter,
}: {
  commands: EventingCommands<ModelProviderPlatformSpendPipeline>;
  sendsAfter: Promise<void> | undefined;
}): EventingCommands<ModelProviderPlatformSpendPipeline> {
  if (!sendsAfter) return commands;
  const sender = commands.requestPlatformUsageWrite;
  const held = new Proxy(sender, {
    get: (target, property, receiver) =>
      property === "send"
        ? (...input: Parameters<typeof sender.send>) => sendsAfter.then(() => sender.send(...input))
        : Reflect.get(target, property, receiver),
  });
  return { ...commands, requestPlatformUsageWrite: held };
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
        processNames: [MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME],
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
