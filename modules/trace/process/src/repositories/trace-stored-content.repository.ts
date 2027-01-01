import type { CodingAgentSpanContentPlace } from "@langwatch/coding-agent-contract";
import type { StoredSpanContentCount, StoredSpanContentQuery } from "@langwatch/trace-contract";

export type StoredSpanContentSearch = Pick<StoredSpanContentQuery, "since" | "changedAt"> & {
  tenantId: string;
  places: readonly CodingAgentSpanContentPlace[];
};

/** Counts a project's stored spans by the attribute names they hold, never reading a value. */
export abstract class TraceStoredContentRepository {
  /** Spans holding at least one of the places' attributes; a span sent twice counts once. */
  abstract countSpans(search: StoredSpanContentSearch): Promise<StoredSpanContentCount>;
}
