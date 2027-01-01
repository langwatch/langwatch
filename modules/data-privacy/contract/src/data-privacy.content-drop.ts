import type { ContentCategory, DataPrivacyScopeType } from "./data-privacy.ts";

/** One stored rule that drops content: what, where and since when, never what a pattern says. */
export interface ContentDropRule {
  scopeType: DataPrivacyScopeType;
  /** Whether it is the tier's personal-projects-only rule. */
  personalOnly: boolean;
  categories: ContentCategory[];
  /** How many custom attribute rows it drops. */
  customDropPatterns: number;
  /** Epoch milliseconds. A rule may have started to drop after it was written. */
  createdAt: number;
  updatedAt: number;
}

/** What one project's rules drop together, and the rules on its chain that drop something. */
export interface ProjectContentDrop {
  projectId: string;
  /** The categories dropped once the nearest scope has won. */
  categories: ContentCategory[];
  customDropPatterns: number;
  /** Nearest scope first. */
  rules: ContentDropRule[];
}

/** Which stored records can hold a dropped category, to look for by field name (ADR-202). */
export interface DroppedFieldFilter {
  /** Attribute names; an entry of a list spelled out by index counts under the list's name. */
  logFields: string[];
  metricFields: string[];
  /** Log events and scopes whose body is itself the content. */
  bodyEvents: string[];
  bodyScopes: string[];
}

/** Stored records of one scope and name that hold the same fields; names, never a value. */
export interface StoredFieldGroup {
  signal: "log" | "metric";
  scopeName: string;
  /** The log event's or the metric's name. */
  recordName: string;
  fieldNames: string[];
  hasBody: boolean;
}

/** Who sent a group that holds a field the rules drop; "none" when it holds no such field. */
export type StoredFieldVerdict = "coding_agent" | "other_app" | "none";

/** Counted records that hold a dropped field. Times are epoch milliseconds. */
export interface StoredContentCount {
  records: number;
  /** Those dated after the last change to any of the project's drop rules. */
  recordsSinceChange: number;
  /** Null when none is counted. */
  oldestAt: number | null;
}

/** One group of stored records with its count; two groups never hold the same record. */
export interface CountedFieldGroup extends StoredFieldGroup, StoredContentCount {}

/** Counts of records that do not overlap, added up. */
export function sumStoredContent(counts: readonly StoredContentCount[]): StoredContentCount {
  const days = counts.flatMap(({ oldestAt }) => (oldestAt === null ? [] : [oldestAt]));
  return {
    records: counts.reduce((sum, { records }) => sum + records, 0),
    recordsSinceChange: counts.reduce((sum, count) => sum + count.recordsSinceChange, 0),
    oldestAt: days.length === 0 ? null : days.reduce((first, day) => Math.min(first, day)),
  };
}

/** What to count for one project. */
export interface StoredContentQuery {
  projectId: string;
  /** The dropped categories. */
  categories: readonly ContentCategory[];
  /** Records from here on are counted; it bounds the partitions read. */
  since: number;
  changedAt: number;
}
