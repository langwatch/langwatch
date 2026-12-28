import type { TraceApi } from "@langwatch/trace-contract";

import type { GatewaySpendState } from "../../../eventing/gateway-spend.projection.ts";
import {
  attributionOfOutcome,
  debitOfOutcome,
  hasAttribution,
  isDebitedOutcome,
  type SpendOutcome,
} from "../../../rules/gateway-debit.rules.ts";
import type { GatewaySpendDebitService } from "./gateway-spend-debit.service.ts";

/** What a spend command carries about its caller. */
interface CallerData {
  tenantId: string;
  trace_id: string;
  end_user_id: string;
  labels: string[];
  metadata: string;
}

interface FoldedSpend {
  tenantId: string;
  state: GatewaySpendState;
}

/**
 * Keeps the end user, labels and metadata of a trace deleted forever out of spend that is still
 * being recorded (ADR-217 §9). Money and identity are untouched, and spend holding none of the
 * three costs no lookup.
 */
export class GatewayErasedSpendService {
  private constructor(
    private readonly traces: Pick<TraceApi, "findErasedTraceIds">,
    private readonly debits: Pick<GatewaySpendDebitService, "write"> | undefined,
  ) {}

  static create({
    traces,
    debits,
  }: {
    traces: Pick<TraceApi, "findErasedTraceIds">;
    /** Absent without the ClickHouse budget ledger, the only store a debit lands in. */
    debits?: Pick<GatewaySpendDebitService, "write"> | undefined;
  }): GatewayErasedSpendService {
    return new GatewayErasedSpendService(traces, debits);
  }

  /** The command's data as its event may be stored. */
  async withoutErasedCaller<Data extends CallerData>(data: Data): Promise<Data> {
    if (!namesCaller(data)) return data;
    const erased = await this.#erasedOf({ projectId: data.tenantId, traceIds: [data.trace_id] });
    if (!erased.has(data.trace_id)) return data;
    return withoutCaller(data);
  }

  /**
   * The same for an outcome. Its event then names no end user, so that person's own budget is
   * debited here, first; the event's debit finds the request in every other budget's ledger.
   */
  async outcomeWithoutErasedCaller<Outcome extends SpendOutcome>(
    outcome: Outcome,
  ): Promise<Outcome["data"]> {
    const { data }: { data: Outcome["data"] } = outcome;
    const kept = await this.withoutErasedCaller(data);
    if (kept !== data) await this.#debitCaller(outcome);
    return kept;
  }

  /** The same for an outcome known to be of an erased trace that it no longer names. */
  async outcomeOfErasedTrace<Outcome extends SpendOutcome>(
    outcome: Outcome,
  ): Promise<Outcome["data"]> {
    const { data }: { data: Outcome["data"] } = outcome;
    if (!namesCaller(data)) return data;
    await this.#debitCaller(outcome);
    return withoutCaller(data);
  }

  /** Folded rows as they may be stored: a fold still queued at the erasure carries its caller. */
  async statesWithoutErasedCaller(
    folded: readonly FoldedSpend[],
  ): Promise<readonly GatewaySpendState[]> {
    const traceIdsByTenant = new Map<string, Set<string>>();
    for (const { tenantId, state } of folded) {
      if (!holdsCaller(state)) continue;
      const traceIds = traceIdsByTenant.get(tenantId) ?? new Set<string>();
      traceIdsByTenant.set(tenantId, traceIds.add(state.traceId));
    }
    const erased = new Map<string, ReadonlySet<string>>();
    for (const [projectId, traceIds] of traceIdsByTenant) {
      erased.set(projectId, await this.#erasedOf({ projectId, traceIds: [...traceIds] }));
    }
    return folded.map(({ tenantId, state }) => {
      const isErased = erased.get(tenantId)?.has(state.traceId);
      return isErased ? { ...state, endUserId: "", labels: [], metadataJson: "" } : state;
    });
  }

  /** Debits every budget the outcome applies to, its end user's own among them. */
  async #debitCaller(outcome: SpendOutcome): Promise<void> {
    if (!outcome.data.end_user_id) return;
    if (!isDebitedOutcome(outcome) || !hasAttribution(outcome)) return;
    const attribution = attributionOfOutcome(outcome);
    const projectId = outcome.data.tenantId;
    await this.debits?.write(debitOfOutcome({ attribution, projectId, outcome }));
  }

  async #erasedOf({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    const named = traceIds.filter((traceId) => traceId !== "");
    if (named.length === 0) return new Set();
    return new Set(await this.traces.findErasedTraceIds({ projectId, traceIds: named }));
  }
}

type Caller = Pick<CallerData, "end_user_id" | "labels" | "metadata">;

const namesCaller = (data: Caller): boolean =>
  Boolean(data.end_user_id || data.metadata || data.labels.length);

const withoutCaller = <Data extends Caller>(data: Data): Data => ({
  ...data,
  end_user_id: "",
  labels: [],
  metadata: "",
});

const holdsCaller = (state: GatewaySpendState): boolean =>
  Boolean(state.endUserId || state.metadataJson || state.labels?.length);
