import {
  sumStoredContent,
  type ContentDropRule,
  type DataPrivacyApi,
  type ProjectContentDrop,
  type StoredContentCount,
  type StoredContentQuery,
} from "@langwatch/data-privacy-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { LogApi } from "@langwatch/log-contract";
import type { MetricApi } from "@langwatch/metric-contract";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_FUNCTION_LIMITS,
  STORED_CONTENT_NOT_COUNTED,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  isoOfMs,
  pageInputOf,
  pageOf,
  scanPageOf,
  type StaffAccessPage,
} from "../rules/staff-access-function.rules.ts";
import { mostFirstKey } from "../rules/staff-access-platform-function.rules.ts";

const logger = createLogger("langwatch:staff-access:drop-rule-reads");

const NAME = "privacy.drop_rules_with_logs";

type DropRuleReadsDeps = Readonly<{
  dataPrivacy: Pick<DataPrivacyApi, "findOrganizationsDroppingContent" | "findProjectContentDrops">;
  organizations: Pick<OrganizationApi, "listAllIds">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  logs: Pick<LogApi, "countStoredLogContent">;
  metrics: Pick<MetricApi, "countStoredMetricContent">;
  traces: Pick<TraceApi, "countStoredSpanContent">;
}>;

type Input = StaffAccessFunctionInput<typeof NAME>;
type Output = StaffAccessFunctionOutput<typeof NAME>;
type OrganizationRow = Output["items"][number];
type ProjectRow = OrganizationRow["projects"]["items"][number];
type Kind = keyof OrganizationRow["stored"];

/** Each kind's count; null for one that was not counted. */
type StoredByKind = Record<Kind, StoredContentCount | null>;
type CountedProject = {
  drop: ProjectContentDrop;
  stored: StoredByKind;
  isUnread: boolean;
};
type DroppingOrganization = { organizationId: string; drops: readonly ProjectContentDrop[] };

/** Projects counted at once over a whole call; each has one read open at a time. */
const COUNTED_AT_ONCE = 4;

const NOT_COUNTED: StoredByKind = {
  codingAgentLogs: null,
  otherAppLogs: null,
  metricPoints: null,
  claudeCodeSpans: null,
};

const LEVEL_OF: Readonly<
  Record<ContentDropRule["scopeType"], ProjectRow["rules"]["items"][number]["level"]>
> = {
  ORGANIZATION: "organization",
  TEAM: "team",
  DEPARTMENT: "department",
  PROJECT: "project",
};

/**
 * privacy.drop_rules_with_logs (ADR-202): the projects whose rules drop content, beside the
 * stored records that hold it all the same. Settings, dates and counts only.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
export class StaffAccessDropRuleReadsService {
  private constructor(private readonly deps: DropRuleReadsDeps) {}

  static create(deps: DropRuleReadsDeps): StaffAccessDropRuleReadsService {
    return new StaffAccessDropRuleReadsService(deps);
  }

  /** One read names the page's organizations that drop content; only those are looked into. */
  async dropRulesWithLogs({ input }: { input: Input }): Promise<Output> {
    const page = await this.droppingPageOf(input);
    const counted = new Map<string, CountedProject>();
    await pMapLimited({
      items: page.items.flatMap(({ drops }) => drops),
      concurrency: COUNTED_AT_ONCE,
      fn: async (drop) => {
        counted.set(drop.projectId, await this.countedProjectOf(drop));
      },
    });
    const projectsOf = (drops: readonly ProjectContentDrop[]) =>
      drops.flatMap(({ projectId }) => counted.get(projectId) ?? []);
    // Paged by id: a count that grows between two pages would move a project past the cursor.
    const projectPage =
      input.organizationId === undefined
        ? { keyOf: mostRecordsFirst, limit: STAFF_ACCESS_FUNCTION_LIMITS.maxPageSize }
        : { keyOf: (row: ProjectRow) => row.projectId, ...pageInputOf(input) };
    return {
      ...page,
      items: page.items.map(({ organizationId, drops }) => ({
        organizationId,
        ...summaryOf(projectsOf(drops)),
        projects: pageOf({
          rows: projectsOf(drops).map(projectRowOf),
          name: `${NAME}.projects`,
          ...projectPage,
        }),
      })),
      totals: {
        organizations: page.items.length,
        ...summaryOf(projectsOf(page.items.flatMap(({ drops }) => drops))),
      },
      notCounted: [...STORED_CONTENT_NOT_COUNTED],
    };
  }

  /** The page's organizations before any count, so none is counted for a page that drops it. */
  private async droppingPageOf(input: Input): Promise<StaffAccessPage<DroppingOrganization>> {
    if (input.organizationId !== undefined) {
      const only = await this.droppingOrganizationOf(input.organizationId);
      const items = only === null ? [] : [only];
      return { items, total: items.length, truncated: false, nextCursor: null };
    }
    const dropping = new Set<string>();
    return scanPageOf({
      listIds: async (request) => {
        const ids = await this.deps.organizations.listAllIds(request);
        const found = await this.deps.dataPrivacy.findOrganizationsDroppingContent({
          organizationIds: ids.ids,
        });
        for (const organizationId of found) dropping.add(organizationId);
        return ids;
      },
      check: async (organizationId) =>
        dropping.has(organizationId) ? this.droppingOrganizationOf(organizationId) : null,
      name: NAME,
      ...pageInputOf(input),
    });
  }

  private async droppingOrganizationOf(
    organizationId: string,
  ): Promise<DroppingOrganization | null> {
    const drops = await this.deps.dataPrivacy.findProjectContentDrops({
      organizationId,
      projectIds: await this.deps.projects.listIdsByOrganization({ organizationId }),
    });
    return drops.length === 0 ? null : { organizationId, drops };
  }

  /** The three stores are asked in turn, so one project never holds three reads open at once. */
  private async countedProjectOf(drop: ProjectContentDrop): Promise<CountedProject> {
    if (drop.categories.length === 0) return { drop, stored: NOT_COUNTED, isUnread: false };
    const query: StoredContentQuery = {
      projectId: drop.projectId,
      categories: drop.categories,
      since: Math.min(...drop.rules.map((rule) => rule.createdAt)),
      changedAt: Math.max(...drop.rules.map((rule) => rule.updatedAt)),
    };
    const { projectId } = drop;
    const logs = await settledCount({
      projectId,
      count: () => this.deps.logs.countStoredLogContent(query),
    });
    const metrics = await settledCount({
      projectId,
      count: () => this.deps.metrics.countStoredMetricContent(query),
    });
    const spans = await settledCount({
      projectId,
      count: () => this.deps.traces.countStoredSpanContent(query),
    });
    return {
      drop,
      stored: {
        codingAgentLogs: logs.isRead ? logs.counted.codingAgents : null,
        otherAppLogs: logs.isRead ? logs.counted.otherApps : null,
        metricPoints: metrics.isRead ? metrics.counted : null,
        claudeCodeSpans: spans.isRead ? spans.counted : null,
      },
      isUnread: !(logs.isRead && metrics.isRead && spans.isRead),
    };
  }
}

type SettledCount<Counted> = { isRead: true; counted: Counted } | { isRead: false };

/** One project's store that cannot be read breaks no listing. */
async function settledCount<Counted>({
  projectId,
  count,
}: {
  projectId: string;
  count: () => Promise<Counted>;
}): Promise<SettledCount<Counted>> {
  try {
    return { isRead: true, counted: await count() };
  } catch (error) {
    logger.warn({ error, projectId }, "Could not count stored content");
    return { isRead: false };
  }
}

function summaryOf(projects: readonly CountedProject[]) {
  const sumOf = (kind: Kind) =>
    countRowOf(sumStoredContent(projects.flatMap(({ stored }) => stored[kind] ?? [])));
  return {
    projectsDropping: projects.length,
    projectsWithRecords: projects.filter(({ stored }) => recordsOf(stored) > 0).length,
    projectsUnread: projects.filter(({ isUnread }) => isUnread).length,
    stored: {
      codingAgentLogs: sumOf("codingAgentLogs"),
      otherAppLogs: sumOf("otherAppLogs"),
      metricPoints: sumOf("metricPoints"),
      claudeCodeSpans: sumOf("claudeCodeSpans"),
    },
  };
}

function recordsOf(stored: Record<Kind, { records: number } | null>): number {
  return Object.values(stored).reduce((sum, count) => sum + (count?.records ?? 0), 0);
}

function mostRecordsFirst({ projectId, stored }: ProjectRow): string {
  return mostFirstKey({ count: recordsOf(stored), id: projectId });
}

function countRowOf(count: StoredContentCount) {
  return { ...count, oldestAt: count.oldestAt === null ? null : isoOfMs(count.oldestAt) };
}

function projectRowOf({ drop, stored }: CountedProject): ProjectRow {
  const rules = drop.rules.map((rule) => ({
    level: LEVEL_OF[rule.scopeType],
    personalProjectsOnly: rule.personalOnly,
    categories: rule.categories,
    customDropPatterns: rule.customDropPatterns,
    createdAt: isoOfMs(rule.createdAt),
    updatedAt: isoOfMs(rule.updatedAt),
  }));
  const countOf = (kind: Kind) => {
    const count = stored[kind];
    return count === null ? null : countRowOf(count);
  };
  return {
    projectId: drop.projectId,
    categories: drop.categories,
    customDropPatterns: drop.customDropPatterns,
    rules: pageOf({
      rows: rules,
      // At most six rules, one per scope, so an index keeps them nearest first.
      keyOf: (rule) => String(rules.indexOf(rule)),
      name: `${NAME}.rules`,
    }),
    stored: {
      codingAgentLogs: countOf("codingAgentLogs"),
      otherAppLogs: countOf("otherAppLogs"),
      metricPoints: countOf("metricPoints"),
      claudeCodeSpans: countOf("claudeCodeSpans"),
    },
  };
}
