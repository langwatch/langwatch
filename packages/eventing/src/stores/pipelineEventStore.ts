import { createTenantId } from "../domain/tenantId.ts";
import type {
  OwnAggregateEvents,
  OwnAggregatesErase,
  OwnAggregatesFind,
  OwnAggregatesOfTraces,
  OwnAggregatesQuery,
  OwnAggregatesRebuild,
  OwnEventStore,
  OwnEventsAppend,
  PriorEventsRead,
} from "../pipeline/feature-eventing.ts";
import { ConfigurationError } from "../services/errorHandling.ts";
import { erasesNothing, eventEraseScope, eventEraseScopeFields } from "./eventEraseScope.ts";
import type { EventStore } from "./eventStore.types.ts";

/** The runtime's log, read at call time: a runtime opens its store only once it initialises. */
export type OwnEventLog = () => OwnEventLogReads | undefined;

/** The runtime's refold of a pipeline's aggregates, read at call time; absent where none runs. */
export type OwnAggregateRefold = () =>
  | ((input: {
      pipeline: string;
      tenantId: string;
      aggregateIds: readonly string[];
    }) => Promise<void>)
  | undefined;

type OwnEventLogReads = Pick<
  EventStore,
  | "getEvents"
  | "findEventsOfAggregates"
  | "storeEvents"
  | "findAggregateIdsOfTraces"
  | "eraseAggregates"
>;

/** Which operation a refusal names. */
type OwnEventOperation = "append" | "read" | "find" | "erase" | "rebuild";

/**
 * One pipeline's own streams over its runtime's event log, bound to the aggregate its
 * definition declares once built. Before that, and where the process opened no log, every
 * operation refuses by name. Spec: packages/eventing/specs/own-event-store.feature.
 */
export class PipelineEventStore implements OwnEventStore {
  static create(options: {
    pipeline: string;
    log: OwnEventLog;
    refold?: OwnAggregateRefold;
  }): PipelineEventStore {
    return new PipelineEventStore(options.pipeline, options.log, options.refold);
  }

  #aggregateType: string | undefined;

  private constructor(
    private readonly pipeline: string,
    private readonly log: OwnEventLog,
    private readonly refold: OwnAggregateRefold = () => void 0,
  ) {}

  /** Binds to the aggregate a built definition declares; naming none leaves it unbound. */
  bindTo(definition: unknown): void {
    this.#aggregateType = aggregateTypeOf(definition);
  }

  readonly append = async ({ tenantId, events }: OwnEventsAppend): Promise<void> => {
    const { aggregateType, log } = this.#open("append");
    const foreign = events.find((event) => event.aggregateType !== aggregateType);
    if (foreign) {
      throw this.#refuse({
        operation: "append",
        details: `appends only its own "${aggregateType}" aggregate, and refused an event of "${foreign.aggregateType}".`,
        context: { aggregateType: foreign.aggregateType },
      });
    }
    await log.storeEvents(events, { tenantId: createTenantId(tenantId) }, aggregateType);
  };

  readonly read: PriorEventsRead = async ({ tenantId, aggregateId, accepts }) => {
    const { aggregateType, log } = this.#open("read");
    const events: readonly unknown[] = await log.getEvents({
      aggregateId,
      context: { tenantId: createTenantId(tenantId) },
      aggregateType,
    });
    return events.filter(accepts);
  };

  readonly findAggregates: OwnAggregatesFind = async <Accepted>({
    aggregates,
    accepts,
  }: OwnAggregatesQuery<Accepted>): Promise<readonly OwnAggregateEvents<Accepted>[]> => {
    const { aggregateType, log } = this.#open("read");
    const asked = new Map(
      aggregates.map(({ tenantId, aggregateId }) => [
        streamKeyOf({ tenantId, aggregateId }),
        { tenantId, aggregateId, events: new Array<Accepted>() },
      ]),
    );
    const stored = await log.findEventsOfAggregates({
      aggregates: [...asked.values()].map(({ tenantId, aggregateId }) => ({
        tenantId: createTenantId(tenantId),
        aggregateId,
      })),
      aggregateType,
    });
    for (const event of stored) {
      const stream = asked.get(streamKeyOf(event));
      if (stream && accepts(event)) stream.events.push(event);
    }
    return [...asked.values()];
  };

  /** Finds only its own aggregate type's streams; a log without the lookup refuses by name. */
  readonly findAggregateIdsOfTraces = async (
    traces: OwnAggregatesOfTraces,
  ): Promise<readonly string[]> => {
    const { aggregateType, log } = this.#open("find");
    if (!log.findAggregateIdsOfTraces) {
      throw this.#refuse({
        operation: "find",
        details: "cannot find its own aggregates by trace: this process's event log does not.",
      });
    }
    return log.findAggregateIdsOfTraces({ ...traces, aggregateType });
  };

  /**
   * Deletes only its own aggregate type's streams, or with a scope only their events naming
   * those traces or ids; a log that cannot erase refuses by name.
   */
  readonly erase = async ({
    tenantId,
    aggregateIds,
    ...scoped
  }: OwnAggregatesErase): Promise<void> => {
    const { aggregateType, log } = this.#open("erase");
    const scope = eventEraseScope(scoped);
    if (aggregateIds.length === 0 || erasesNothing(scope)) return;
    if (!log.eraseAggregates) {
      throw this.#refuse({
        operation: "erase",
        details: "cannot erase its own events: this process's event log does not erase.",
      });
    }
    await log.eraseAggregates({
      tenantId,
      aggregateType,
      aggregateIds,
      ...eventEraseScopeFields(scope),
    });
  };

  /** Refolds only its own aggregates; a process whose eventing does not refold refuses by name. */
  readonly rebuild = async ({ tenantId, aggregateIds }: OwnAggregatesRebuild): Promise<void> => {
    this.#open("rebuild");
    if (aggregateIds.length === 0) return;
    const refold = this.refold();
    if (!refold) {
      throw this.#refuse({
        operation: "rebuild",
        details: "cannot rebuild its own aggregates: this process's eventing does not refold.",
      });
    }
    await refold({ pipeline: this.pipeline, tenantId, aggregateIds });
  };

  #open(operation: OwnEventOperation): {
    aggregateType: string;
    log: OwnEventLogReads;
  } {
    const aggregateType = this.#aggregateType;
    if (aggregateType === void 0) {
      throw this.#refuse({
        operation,
        details: `cannot ${operation} its own events before its definition names an aggregate.`,
      });
    }
    const log = this.log();
    if (log === void 0) {
      throw this.#refuse({
        operation,
        details: `cannot ${operation} its own events: this process's eventing holds no event log.`,
      });
    }
    return { aggregateType, log };
  }

  #refuse({
    operation,
    details,
    context = {},
  }: {
    operation: OwnEventOperation;
    details: string;
    context?: Record<string, unknown>;
  }): ConfigurationError {
    return new ConfigurationError("PipelineEventStore", `Pipeline "${this.pipeline}" ${details}`, {
      ...context,
      pipeline: this.pipeline,
      operation,
    });
  }
}

/** The aggregate a built definition declares, read without asserting a shape it may not have. */
function aggregateTypeOf(definition: unknown): string | undefined {
  if (typeof definition !== "object" || definition === null) return void 0;
  if (!("aggregate" in definition)) return void 0;
  const aggregate = definition.aggregate;
  if (typeof aggregate !== "object" || aggregate === null || !("type" in aggregate)) return void 0;
  return typeof aggregate.type === "string" ? aggregate.type : void 0;
}

/** One stream's key in a many-aggregate read: its tenant and aggregate id together. */
function streamKeyOf({ tenantId, aggregateId }: { tenantId: string; aggregateId: string }): string {
  return `${tenantId}\n${aggregateId}`;
}
