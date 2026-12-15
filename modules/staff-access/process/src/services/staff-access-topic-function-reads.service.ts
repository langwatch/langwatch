import type { ProjectApi } from "@langwatch/project-contract";
import type {
  STAFF_ACCESS_TOPIC_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { TopicApi, TopicHealth } from "@langwatch/topic-contract";

import {
  isoOfMs,
  pageInputOf,
  pageOf,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";

type Output = StaffAccessFunctionOutput<"org.topic_health">;
type TopicReadsDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  topics: Pick<TopicApi, "findHealth">;
}>;

/** The topic ops function's read, through topic's `*Api` (§3); ids and counts only. */
export class StaffAccessTopicFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_TOPIC_FUNCTIONS>;

  private constructor(private readonly deps: TopicReadsDeps) {
    this.reads = { "org.topic_health": (call) => this.topicHealth(call) };
  }

  static create(deps: TopicReadsDeps): StaffAccessTopicFunctionReadsService {
    return new StaffAccessTopicFunctionReadsService(deps);
  }

  /** Pages the organization's projects first, so topic is asked about the page's only. */
  private async topicHealth({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"org.topic_health">;
    organizationId: string;
  }): Promise<Output> {
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    const page = pageOf({
      rows: projectIds,
      keyOf: (projectId) => projectId,
      name: "org.topic_health",
      ...pageInputOf(input),
    });
    const health =
      page.items.length === 0
        ? []
        : await this.deps.topics.findHealth({ projectIds: [...page.items] });
    return {
      ...page,
      items: health.map((row) => answerOf({ row, weekly: input.weekly === true })),
    };
  }
}

function answerOf({ row, weekly }: { row: TopicHealth; weekly: boolean }): Output["items"][number] {
  const weeks = row.weeks.map((week) => ({
    weekStart: isoOfMs(week.weekStartMs),
    resolved: week.resolved,
    dangling: week.dangling,
    empty: week.empty,
    unlabelled: week.unlabelled,
  }));
  return {
    projectId: row.projectId,
    topics: row.topics,
    subtopics: row.subtopics,
    windowStart: isoOfMs(row.windowStartMs),
    windowEnd: isoOfMs(row.windowEndMs),
    resolved: row.labels.resolved,
    dangling: row.labels.dangling,
    empty: row.labels.empty,
    unlabelled: row.labels.unlabelled,
    weeks: weekly
      ? { items: weeks, total: weeks.length, truncated: false, nextCursor: null }
      : null,
    lastRunAt: row.lastRunAt === null ? null : isoOfMs(row.lastRunAt),
    lastRunOutcome: row.lastRunOutcome,
    lastRunMode: row.lastRunMode,
    lastRunErrorCode: row.lastRunErrorCode,
    runInProgress: row.isRunInProgress,
  };
}
