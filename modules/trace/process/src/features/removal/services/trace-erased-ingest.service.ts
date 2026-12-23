import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import type { RecordSpanCommandData } from "@langwatch/trace-contract";

import type { TraceSpanIngest } from "../../../services/trace-metadata-write.service.ts";
import { TraceIngressErasures } from "../../ingestion/services/trace-span-collection.service.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";

/** How long a tenant with no erased trace is believed to have none. */
export const NO_ERASURES_TTL_MS = 30_000;

/** Tenants remembered per process; the oldest answer is forgotten first. */
const MAX_REMEMBERED_TENANTS = 50_000;

const NONE: ReadonlySet<string> = new Set();

type TenantAnswer = { hasErasures: Promise<boolean>; checkedAt: number };

/**
 * Which incoming spans belong to an erased trace (ADR-217 §9). A tenant with no erasure costs one
 * probe per {@link NO_ERASURES_TTL_MS}; once it has one, each batch asks for its own trace ids. A
 * failed lookup admits the spans: the read fence still hides them.
 */
export class TraceErasedIngestService extends TraceIngressErasures {
  readonly #removals: TraceRemovalRepository;
  readonly #now: () => number;
  readonly #tenants = new Map<string, TenantAnswer>();
  readonly #logger = createLogger("langwatch:trace:erased-ingest");

  private constructor({ removals, now }: { removals: TraceRemovalRepository; now: () => number }) {
    super();
    this.#removals = removals;
    this.#now = now;
  }

  static create({
    removals,
    now = () => nowInstant().epochMilliseconds,
  }: {
    removals: TraceRemovalRepository;
    now?: () => number;
  }): TraceErasedIngestService {
    return new TraceErasedIngestService({ removals, now });
  }

  async erasedTraceIds({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    if (traceIds.length === 0) return NONE;
    try {
      if (!(await this.#hasErasures(tenantId))) return NONE;
      return await this.#removals.findErasedTraceIds({ tenantId, traceIds });
    } catch (error) {
      this.#logger.warn({ error, tenantId }, "Erased-trace lookup failed; admitting the spans");
      return NONE;
    }
  }

  /** The asked traces deleted forever, from the removal store itself; a failed lookup throws. */
  async confirmedErasedTraceIds({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    if (traceIds.length === 0) return NONE;
    return this.#removals.findErasedTraceIds({ tenantId, traceIds });
  }

  /** The direct ingress doors' sender: a span of an erased trace is dropped before its event. */
  gate(ingest: TraceSpanIngest): TraceSpanIngest {
    return {
      recordSpan: async (data: RecordSpanCommandData) => {
        const erased = await this.erasedTraceIds({
          tenantId: data.tenantId,
          traceIds: [data.span.traceId],
        });
        if (erased.has(data.span.traceId)) return;
        return ingest.recordSpan(data);
      },
    };
  }

  /** A 'deleted' row is final, so a tenant that has one is remembered for good. */
  #hasErasures(tenantId: string): Promise<boolean> {
    const now = this.#now();
    const known = this.#tenants.get(tenantId);
    if (known && now - known.checkedAt < NO_ERASURES_TTL_MS) return known.hasErasures;
    const hasErasures = this.#removals.hasErasedTraces({ tenantId });
    this.#remember(tenantId, { hasErasures, checkedAt: now });
    hasErasures
      .then((answer) => {
        if (answer) this.#remember(tenantId, { hasErasures, checkedAt: Number.POSITIVE_INFINITY });
      })
      .catch(() => this.#tenants.delete(tenantId));
    return hasErasures;
  }

  #remember(tenantId: string, answer: TenantAnswer): void {
    this.#tenants.delete(tenantId);
    this.#tenants.set(tenantId, answer);
    if (this.#tenants.size <= MAX_REMEMBERED_TENANTS) return;
    const oldest = this.#tenants.keys().next();
    if (!oldest.done) this.#tenants.delete(oldest.value);
  }
}
