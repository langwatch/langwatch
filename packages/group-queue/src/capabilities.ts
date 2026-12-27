import { sendPreparedInOrder } from "./boundedStaging.ts";
import type {
  GroupQueueDefinition,
  GroupQueueDependencies,
  GroupQueueGroupBatching,
  GroupQueueHandlerContext,
  GroupQueueRuntimeDefinition,
  JobDelivery,
  ListedRun,
  QueueSendOptions,
  QueueSendResult,
} from "./contracts.ts";
import { GroupQueueProcessor } from "./groupQueue.ts";

function assertRuleResult(rule: "groupBy" | "identify", value: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Group Queue ${rule}(payload) must return a non-empty string`);
  }
  return value;
}

function validateDependencies<Payload extends Record<string, unknown>, Destination>(
  dependencies: GroupQueueDependencies<Payload, Destination>,
): void {
  const concurrency = dependencies.policy?.globalConcurrency;
  if (concurrency !== undefined && (!Number.isSafeInteger(concurrency) || concurrency <= 0)) {
    throw new Error("Group Queue globalConcurrency must be a positive integer");
  }
  const drainTimeoutMs = dependencies.policy?.drainTimeoutMs;
  if (drainTimeoutMs !== undefined && (!Number.isFinite(drainTimeoutMs) || drainTimeoutMs <= 0)) {
    throw new Error("Group Queue drainTimeoutMs must be a positive number");
  }
  for (const [name, value] of Object.entries({
    tenantConcurrencyCap: dependencies.policy?.tenantConcurrencyCap,
    globalConcurrencyBudget: dependencies.policy?.globalConcurrencyBudget,
    confirmedDeathThreshold: dependencies.policy?.confirmedDeathThreshold,
    quarantineFailureThreshold: dependencies.policy?.quarantineFailureThreshold,
    bisectionSplitBudget: dependencies.policy?.bisectionSplitBudget,
    settleWindowMs: dependencies.policy?.settleWindowMs,
    groupBatchMaxGroups: dependencies.policy?.groupBatchMaxGroups,
    groupBatchMaxBytes: dependencies.policy?.groupBatchMaxBytes,
  })) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`Group Queue ${name} must be a non-negative integer`);
    }
  }
}

function runtimeDefinition<Payload extends Record<string, unknown>, Destination>({
  definition,
  process,
  processBatch,
  processGroups,
  groupBatchRoutes,
  dependencies,
}: {
  definition: GroupQueueDefinition<Payload>;
  process: GroupQueueRuntimeDefinition<Payload>["process"];
  processBatch?: GroupQueueRuntimeDefinition<Payload>["processBatch"];
  processGroups?: GroupQueueRuntimeDefinition<Payload>["processGroups"];
  groupBatchRoutes?: GroupQueueRuntimeDefinition<Payload>["groupBatchRoutes"];
  dependencies: GroupQueueDependencies<Payload, Destination>;
}): GroupQueueRuntimeDefinition<Payload> {
  return {
    name: definition.transportName,
    process,
    processBatch,
    processGroups,
    groupBatchRoutes,
    groupKey: (payload) => assertRuleResult("groupBy", definition.groupBy(payload)),
    identify: (payload) => assertRuleResult("identify", definition.identify(payload)),
    score: definition.score,
    spanAttributes: definition.spanAttributes,
    delay: definition.delay,
    deduplication: definition.deduplication,
    coalesceMaxBatch: definition.coalescing?.maxItems,
    coalesceMaxBytes: definition.coalescing?.maxBytes,
    onExhausted: definition.onExhausted,
    keepsPlace: definition.keepsPlace,
    limitedGroups: definition.limitedGroups,
    options: { globalConcurrency: dependencies.policy?.globalConcurrency },
  };
}

function processorOptions<Payload extends Record<string, unknown>, Destination>(
  dependencies: GroupQueueDependencies<Payload, Destination>,
  consumerEnabled: boolean,
) {
  return {
    consumerEnabled,
    objectStoreFor: dependencies.objectStoreFor,
    resolveStorageDestination: dependencies.resolveStorageDestination,
    mintUri: dependencies.mintUri,
    activity: dependencies.activity,
    context: dependencies.context,
    failures: dependencies.failures,
    drainTimeoutMs: dependencies.policy?.drainTimeoutMs,
    policy: dependencies.policy,
    dispatchGroupAllowListKey: dependencies.dispatchGroupAllowListKey,
    dispatchListed: dependencies.dispatchListed,
  };
}

export class GroupQueueProducer<Payload extends Record<string, unknown>, Destination = unknown> {
  readonly definition: GroupQueueDefinition<Payload>;
  readonly #processor: GroupQueueProcessor<Payload, Destination>;

  constructor(
    definition: GroupQueueDefinition<Payload>,
    dependencies: GroupQueueDependencies<Payload, Destination>,
  ) {
    validateDependencies(dependencies);
    this.definition = definition;
    this.#processor = new GroupQueueProcessor(
      runtimeDefinition({
        definition,
        dependencies,
        process: async () => {
          throw new Error("A producer cannot execute queue work");
        },
      }),
      dependencies.redis,
      processorOptions(dependencies, false),
    );
  }

  async send(payload: Payload, options?: QueueSendOptions<Payload>): Promise<void> {
    await this.#processor.send(this.definition.payload.parse(payload), options);
  }

  async sendBatch(
    payloads: readonly Payload[],
    options?: QueueSendOptions<Payload>,
  ): Promise<void> {
    const decoded = payloads.map((payload) => this.definition.payload.parse(payload));
    await this.#processor.sendBatch(decoded, options);
  }

  /** Stages each payload as `send` would, in bounded batches; one answer per payload, in order. */
  sendEach(
    payloads: readonly Payload[],
    options?: QueueSendOptions<Payload>,
  ): Promise<QueueSendResult[]> {
    return sendPreparedInOrder({
      inputs: payloads,
      prepare: (payload) => this.definition.payload.parse(payload),
      send: (decoded) => this.#processor.sendEach(decoded, options),
    });
  }

  waitUntilReady(): Promise<void> {
    return this.#processor.waitUntilReady();
  }

  /** See GroupQueueProcessor.registerPreflightGroups — a producer registers, never consumes. */
  registerPreflightGroups(resolveGroupIds: () => readonly (string | undefined)[]): Promise<void> {
    return this.#processor.registerPreflightGroups(resolveGroupIds);
  }

  /** See GroupQueueProcessor.waitUntilPreflightIdle. */
  waitUntilPreflightIdle(): Promise<void> {
    return this.#processor.waitUntilPreflightIdle();
  }

  /** See GroupQueueProcessor.runListedWork. */
  runListedWork<Result>(input: {
    name: string;
    timeoutMs: number;
    mustShrink?: boolean;
    work: (list?: ListedRun) => Promise<Result>;
  }): Promise<Result> {
    return this.#processor.runListedWork(input);
  }

  close(): Promise<void> {
    return this.#processor.close();
  }
}

export class GroupQueueConsumer<Payload extends Record<string, unknown>, Destination = unknown> {
  readonly definition: GroupQueueDefinition<Payload>;
  readonly #dependencies: GroupQueueDependencies<Payload, Destination>;

  constructor(
    definition: GroupQueueDefinition<Payload>,
    dependencies: GroupQueueDependencies<Payload, Destination>,
  ) {
    validateDependencies(dependencies);
    this.definition = definition;
    this.#dependencies = dependencies;
  }

  handle(
    handler: (payload: Payload, context: GroupQueueHandlerContext) => Promise<void>,
  ): RunningGroupQueueConsumer<Payload, Destination> {
    return this.start({ each: handler });
  }

  handleBatch(options: {
    each: (payload: Payload, context: GroupQueueHandlerContext) => Promise<void>;
    batch: (payloads: Payload[], context: GroupQueueHandlerContext) => Promise<void>;
    /** Ready groups of one handler and tenant in one call (ARCHITECTURE §9). */
    groups?: GroupQueueGroupBatching<Payload>;
  }): RunningGroupQueueConsumer<Payload, Destination> {
    if (!this.definition.coalescing) {
      throw new Error(
        `Group Queue "${this.definition.name}" must define coalescing before registering a batch handler`,
      );
    }
    return this.start(options);
  }

  private start(handlers: {
    each: (payload: Payload, context: GroupQueueHandlerContext) => Promise<void>;
    batch?: (payloads: Payload[], context: GroupQueueHandlerContext) => Promise<void>;
    groups?: GroupQueueGroupBatching<Payload>;
  }): RunningGroupQueueConsumer<Payload, Destination> {
    const abort = new AbortController();
    const context = (delivery?: JobDelivery): GroupQueueHandlerContext => ({
      attempt: delivery?.attempt ?? 1,
      isContinuation: delivery?.isContinuation,
      jobId: delivery?.jobId,
      jobIds: delivery?.jobIds,
      signal: abort.signal,
    });
    const processor = new GroupQueueProcessor(
      runtimeDefinition({
        definition: this.definition,
        dependencies: this.#dependencies,
        process: async (payload, delivery) => {
          const decoded = this.definition.payload.parse(payload);
          await handlers.each(decoded, context(delivery));
        },
        processBatch: handlers.batch
          ? async (payloads, delivery) => {
              const decoded = payloads.map((payload) => this.definition.payload.parse(payload));
              await handlers.batch!(decoded, context(delivery));
            }
          : undefined,
        processGroups: handlers.groups
          ? async (entries) => {
              await handlers.groups!.run(
                entries.map((entry) => ({
                  payloads: entry.payloads.map((payload) => this.definition.payload.parse(payload)),
                  context: context(entry.delivery),
                })),
              );
            }
          : undefined,
        groupBatchRoutes: handlers.groups?.routes,
      }),
      this.#dependencies.redis,
      processorOptions(this.#dependencies, true),
    );
    return new RunningGroupQueueConsumer(processor, abort);
  }
}

export class RunningGroupQueueConsumer<
  Payload extends Record<string, unknown>,
  Destination = unknown,
> {
  readonly #processor: GroupQueueProcessor<Payload, Destination>;
  readonly #abort: AbortController;

  constructor(processor: GroupQueueProcessor<Payload, Destination>, abort: AbortController) {
    this.#processor = processor;
    this.#abort = abort;
  }

  waitUntilReady(): Promise<void> {
    return this.#processor.waitUntilReady();
  }

  setConcurrency(value: number): void {
    this.#processor.setConcurrency(value);
  }

  /** Claims no new job; jobs already claimed run to completion. Idempotent. */
  pause(): void {
    this.#processor.pause();
  }

  /** Claims again after `pause`. Idempotent. */
  resume(): void {
    this.#processor.resume();
  }

  async close(): Promise<void> {
    try {
      await this.#processor.close();
    } catch (error) {
      this.#abort.abort();
      throw error;
    }
  }
}
