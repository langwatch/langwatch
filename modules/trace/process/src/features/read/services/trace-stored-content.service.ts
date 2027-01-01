import { codingAgentSpanContentPlaces } from "@langwatch/coding-agent-contract";
import type { StoredSpanContentCount, StoredSpanContentQuery } from "@langwatch/trace-contract";

import type { TraceStoredContentRepository } from "../../../repositories/trace-stored-content.repository.ts";

/**
 * How many of a project's stored coding agent spans hold a field its rules drop, under the
 * agent's own names, for a staff read (ADR-202). Attribute names and counts only.
 * Spec: modules/trace/specs/trace-ops-reads.feature
 */
export class TraceStoredContentService {
  private constructor(private readonly stored: TraceStoredContentRepository) {}

  static create({ stored }: { stored: TraceStoredContentRepository }): TraceStoredContentService {
    return new TraceStoredContentService(stored);
  }

  countStoredSpanContent({
    projectId,
    categories,
    since,
    changedAt,
  }: StoredSpanContentQuery): Promise<StoredSpanContentCount> {
    return this.stored.countSpans({
      tenantId: projectId,
      places: codingAgentSpanContentPlaces({ categories }),
      since,
      changedAt,
    });
  }
}
