import { sumStoredContent } from "@langwatch/data-privacy-contract";
import type { StoredSpanContentCount } from "@langwatch/trace-contract";

import {
  TraceStoredContentRepository,
  type StoredSpanContentSearch,
} from "../trace-stored-content.repository.ts";
import type { MemoryTraceSpanStore } from "./memory.trace-span.store.ts";

/** The count over the spans the memory span store holds. */
export class MemoryTraceStoredContentRepository extends TraceStoredContentRepository {
  private constructor(private readonly spans: Pick<MemoryTraceSpanStore, "findByTenants">) {
    super();
  }

  static create(
    spans: Pick<MemoryTraceSpanStore, "findByTenants">,
  ): MemoryTraceStoredContentRepository {
    return new MemoryTraceStoredContentRepository(spans);
  }

  async countSpans({
    tenantId,
    places,
    since,
    changedAt,
  }: StoredSpanContentSearch): Promise<StoredSpanContentCount> {
    const holding = this.spans
      .findByTenants({ tenantIds: [tenantId] })
      .filter((span) => span.startTimeUnixMs >= since)
      .filter((span) =>
        places.some(({ spanName, eventName, keys }) => {
          const holders =
            eventName === null
              ? [span.spanAttributes]
              : span.events
                  .filter(({ name }) => name === eventName)
                  .map((event) => event.attributes);
          return (
            span.name === spanName &&
            holders.some((attributes) => keys.some((key) => Object.hasOwn(attributes, key)))
          );
        }),
      );
    const bySpan = new Map(holding.map((span) => [`${span.traceId}/${span.spanId}`, span]));
    return sumStoredContent(
      [...bySpan.values()].map(({ startTimeUnixMs }) => ({
        records: 1,
        recordsSinceChange: startTimeUnixMs >= changedAt ? 1 : 0,
        oldestAt: startTimeUnixMs,
      })),
    );
  }
}
