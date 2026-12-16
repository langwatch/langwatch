import type { TraceApi } from "@langwatch/trace-contract";
import { withoutOcsfUsers } from "@langwatch/webhook-contract";
import { z } from "zod";

import type { DeliverPayload } from "../rules/webhook-delivery-contract.rules.ts";

/** What a spend event and a delivery's attribution both say about the caller. */
interface SpendCaller {
  trace_id: string;
  end_user_id: string;
  labels: string[];
  metadata: string;
}

interface SpendHandedOver {
  spend: { data: SpendCaller & { tenantId: string } };
}

const NO_CALLER = { end_user_id: "", labels: [], metadata: "" };

/** A body built from a trace; only an OCSF event names one this way. */
const tracedBodySchema = z.object({
  unmapped: z.object({ langwatch: z.object({ trace_id: z.string().min(1) }) }),
});
const jsonBodySchema = z.record(z.string(), z.json());

/**
 * Keeps the person of a trace deleted forever out of deliveries that reach webhook, or an
 * endpoint, after the erasure ran (ADR-217 §9). Ids and amounts are untouched.
 */
export class WebhookErasedCallerService {
  private constructor(private readonly traces: Pick<TraceApi, "findErasedTraceIds">) {}

  static create({
    traces,
  }: {
    traces: Pick<TraceApi, "findErasedTraceIds">;
  }): WebhookErasedCallerService {
    return new WebhookErasedCallerService(traces);
  }

  /** A spend delivery request as its event may be stored. */
  async requestWithoutErasedCaller<Request extends SpendHandedOver>(
    request: Request,
  ): Promise<Request> {
    const { data } = request.spend;
    const kept = await this.#withoutErasedCaller({ projectId: data.tenantId, caller: data });
    return kept === data ? request : { ...request, spend: { ...request.spend, data: kept } };
  }

  /** A `deliver` payload as an endpoint's stream may keep and send it. */
  async deliveryWithoutErasedCaller(
    payload: DeliverPayload,
  ): Promise<{ delivery: DeliverPayload; isErased: boolean }> {
    const { attribution, project_id: projectId } = payload;
    const traceId = attribution?.trace_id;
    // Asked even when the payload names no one: the request's stored state may still do.
    if (!attribution || !traceId || !(await this.#isErased({ projectId, traceId }))) {
      return { delivery: payload, isErased: false };
    }
    return {
      delivery: { ...payload, attribution: { ...attribution, ...NO_CALLER } },
      isErased: true,
    };
  }

  /** A producer's body as an endpoint's stream may keep it: only an OCSF event names a trace. */
  async bodyWithoutErasedUsers({
    projectId,
    body,
  }: {
    projectId: string | undefined;
    body: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const traced = tracedBodySchema.safeParse(body);
    if (!projectId || !traced.success) return body;
    const { trace_id: traceId } = traced.data.unmapped.langwatch;
    if (!(await this.#isErased({ projectId, traceId }))) return body;
    return withoutOcsfUsers(jsonBodySchema.parse(body));
  }

  async #withoutErasedCaller<Caller extends SpendCaller>({
    projectId,
    caller,
  }: {
    projectId: string;
    caller: Caller;
  }): Promise<Caller> {
    const { trace_id: traceId, end_user_id: endUserId, labels, metadata } = caller;
    if (!endUserId && !metadata && labels.length === 0) return caller;
    if (!traceId || !(await this.#isErased({ projectId, traceId }))) return caller;
    return { ...caller, ...NO_CALLER };
  }

  async #isErased({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<boolean> {
    const erased = await this.traces.findErasedTraceIds({ projectId, traceIds: [traceId] });
    return erased.includes(traceId);
  }
}
