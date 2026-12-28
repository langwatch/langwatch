/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import type { StoredContentCount, StoredContentQuery } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { StaffAccessDropRuleReadsService } from "../staff-access-drop-rule-reads.service.ts";
import { inFlightCounter } from "./support/in-flight.ts";

const NOTHING: StoredContentCount = { records: 0, recordsSinceChange: 0, oldestAt: null };
const WRITTEN = Date.parse("2026-10-01T08:00:00Z");

/** Organizations by id with the metric points each of their projects holds; all drop input. */
function readsOver(organizations: Record<string, Record<string, number>>) {
  const counted: string[] = [];
  const reads = inFlightCounter();
  const recordsOf = Object.assign({}, ...Object.values(organizations)) as Record<string, number>;
  const service = StaffAccessDropRuleReadsService.create({
    organizations: {
      listAllIds: async (page) => ({
        ids: Object.keys(organizations).filter((id) => id > (page?.after ?? "")),
        next: null,
      }),
    },
    projects: {
      listIdsByOrganization: async ({ organizationId }) =>
        Object.keys(organizations[organizationId] ?? {}),
    },
    dataPrivacy: {
      findOrganizationsDroppingContent: async ({ organizationIds }) => [...organizationIds],
      findProjectContentDrops: async ({ projectIds }) =>
        projectIds.map((projectId) => ({
          projectId,
          categories: ["input"],
          customDropPatterns: 0,
          rules: [
            {
              scopeType: "ORGANIZATION",
              personalOnly: false,
              categories: ["input"],
              customDropPatterns: 0,
              createdAt: WRITTEN,
              updatedAt: WRITTEN,
            },
          ],
        })),
    },
    logs: { countStoredLogContent: async () => ({ codingAgents: NOTHING, otherApps: NOTHING }) },
    metrics: {
      countStoredMetricContent: ({ projectId }: StoredContentQuery) => {
        counted.push(projectId);
        const records = recordsOf[projectId] ?? 0;
        return reads.track({ records, recordsSinceChange: records, oldestAt: WRITTEN });
      },
    },
    traces: { countStoredSpanContent: async () => NOTHING },
  });
  return { service, counted, reads };
}

describe("given ten organizations with a project each that drops input", () => {
  /** @scenario "privacy.drop_rules_with_logs counts only what a page answers" */
  it("counts each project once over all the pages, and at most four at a time", async () => {
    const ids = Array.from({ length: 10 }, (_, index) => `organization_${index}`);
    const { service, counted, reads } = readsOver(
      Object.fromEntries(ids.map((id) => [id, { [`project_of_${id}`]: 1 }])),
    );

    const answered: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.dropRulesWithLogs({
        input: { limit: 5, ...(cursor === undefined ? {} : { cursor }) },
      });
      answered.push(...page.items.map(({ organizationId }) => organizationId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(answered).toEqual(ids);
    expect(counted.toSorted()).toEqual(ids.map((id) => `project_of_${id}`));
    expect(reads.counter.most).toBe(4);
  });
});

describe("given two organizations whose projects hold metric points", () => {
  /** @scenario "privacy.drop_rules_with_logs sums over projects and organizations" */
  it("sums the counts per organization and in totals", async () => {
    const { service } = readsOver({
      acme: { project_a: 1, project_b: 5 },
      globex: { project_c: 9 },
    });

    const page = await service.dropRulesWithLogs({ input: {} });

    const oldestAt = "2026-10-01T08:00:00.000Z";
    const sumOf = (records: number) => ({
      stored: { metricPoints: { records, recordsSinceChange: records, oldestAt } },
    });
    expect(page.items).toMatchObject([
      { organizationId: "acme", projectsDropping: 2, projectsWithRecords: 2, ...sumOf(6) },
      { organizationId: "globex", projectsDropping: 1, projectsWithRecords: 1, ...sumOf(9) },
    ]);
    expect(page.totals).toMatchObject({ organizations: 2, projectsDropping: 3, ...sumOf(15) });
  });
});

describe("given an organization with three projects that drop input", () => {
  /** @scenario "privacy.drop_rules_with_logs pages the projects of one organization" */
  it("answers one project per page beside the counts of all three", async () => {
    const { service, counted } = readsOver({
      acme: { project_a: 1, project_b: 5, project_c: 3 },
      globex: { project_d: 9 },
    });

    const answered: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.dropRulesWithLogs({
        input: { organizationId: "acme", limit: 1, ...(cursor === undefined ? {} : { cursor }) },
      });
      expect(page).toMatchObject({ nextCursor: null, totals: { projectsDropping: 3 } });
      expect(page.items[0]?.stored.metricPoints.records).toBe(9);
      const projects = page.items[0]?.projects;
      answered.push(...(projects?.items ?? []).map(({ projectId }) => projectId));
      cursor = projects?.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(answered).toEqual(["project_a", "project_b", "project_c"]);
    expect(counted).not.toContain("project_d");
  });
});
