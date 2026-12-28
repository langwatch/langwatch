/**
 * ADR-202: a staff key approved for `org:metadata` reads every route its permission bag opens,
 * unless the route declares `.servesContent()`. This pins, from the installed declarations, which
 * reads that key reaches and how each is classed, so a new one fails here until someone decides.
 * @vitest-environment node
 * @see modules/staff-access/specs/staff-access-use.feature
 */
import { STAFF_READER_METADATA_PERMISSIONS } from "@langwatch/authz-contract";
import { describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";

/** The doors a staff organization key passes. */
const KEY_DOORS = new Set(["project", "organization", "api_key"]);
const READ_METHODS = new Set(["GET", "HEAD"]);
/** A read the declaration sends as a POST (`withoutAudit`), as the runtime tells one apart. */
const READ_SENT_AS_A_POST = "read sent as a POST";

/** Reads that answer what the organization's users or runs wrote: refused without org:content. */
const CONTENT_ROUTES = [
  "GET evaluations.getApiEvaluationsV3RunsByRunIdResults",
  "GET experiments.getApiExperimentsRunsByRunIdResults",
  "GET files.readNamedProjectStoredObjectBytes",
  "GET files.readProjectStoredObjectBytes",
  "GET files.readStoredObjectBytes",
  "GET insights.getApiInsights",
  "GET insights.getApiInsightsById",
  "GET instant-evals.listInstantEvalRunResults",
  "GET instant-evals.sampleInstantEvalRun",
  "GET monitors.getApiMonitorsByMonitorIdBatches",
  "GET monitors.getApiMonitorsByMonitorIdResults",
  "GET monitors.getApiMonitorsByMonitorIdResultsLatest",
  "GET monitors.getApiMonitorsByMonitorIdTopics",
  "GET monitors.getApiMonitorsResultsSummary",
  "GET stored-objects.getStoredObject",
  "POST query.postApiV1Query",
];

/** Reads reviewed as setup, configuration or aggregates only: an org:metadata key may call them. */
const METADATA_ROUTES = [
  "GET agents.getAgent",
  "GET agents.listAgentVersions",
  "GET agents.listAgents",
  "GET analytics-reports.getApiV1AnalyticsReports",
  "GET analytics-reports.getApiV1AnalyticsReportsByReportId",
  "GET coding-agent-v1.getOrganizationCodingAgentPullRequestUsage",
  "GET dashboard-widgets.getApiV1ProjectsByProjectIdAnalyticsDashboardWidgets",
  "GET dashboard-widgets.getApiV1ProjectsByProjectIdAnalyticsDashboardWidgetsByWidgetId",
  "GET dashboards.getApiDashboards",
  "GET dashboards.getApiDashboardsByDashboardId",
  "GET dashboards.getApiDashboardsByDashboardIdWidgets",
  "GET dashboards.getApiDashboardsByDashboardIdWidgetsByWidgetId",
  "GET data-privacy.getDataPrivacyEffectivePolicy",
  "GET evaluations.getApiEvaluationsV3Runs",
  "GET evaluations.getApiEvaluationsV3RunsByRunId",
  "GET evaluators.getApiEvaluators",
  "GET evaluators.getApiEvaluatorsByIdOrSlug",
  "GET evaluators.getApiEvaluatorsTemplates",
  "GET evaluators.getApiEvaluatorsVersions",
  "GET experiments.getApiExperimentsRuns",
  "GET experiments.getApiExperimentsRunsByRunId",
  "GET gateway.getApiGatewayV1VirtualKeysByIdSpend",
  "GET graphs.getApiGraphs",
  "GET graphs.getApiGraphsById",
  "GET insights.getApiInsightsByIdReactions",
  "GET instant-evals.getInstantEvalAccess",
  "GET instant-evals.getInstantEvalRun",
  "GET instant-evals.listInstantEvalRuns",
  "GET langy.langyLocalReadCall",
  "GET langy.langyLocalReadWait",
  "GET langy.langyLocalWorkspace",
  "GET langy.langyUiActionsList",
  "GET me.getApiMeProject",
  "GET me.getApiMeUsage",
  "GET model-defaults.getApiModelDefaults",
  "GET model-providers.getApiModelProviders",
  "GET monitors.getApiMonitors",
  "GET monitors.getApiMonitorsById",
  "GET monitors.getApiMonitorsDefaults",
  "GET monitors.getApiMonitorsTemplateSpanNames",
  "GET onboarding.getApiOnboardingGuided",
  "GET project-analytics-boards.getApiV1ProjectsByProjectIdAnalyticsBoards",
  "GET project-analytics-boards.getApiV1ProjectsByProjectIdAnalyticsBoardsByDashboardId",
  "GET project-analytics-boards.getApiV1ProjectsByProjectIdAnalyticsDashboards",
  "GET project-analytics-boards.getApiV1ProjectsByProjectIdAnalyticsDashboardsByDashboardId",
  "GET projects.getProject",
  "GET projects.getProjectApiKey",
  "GET projects.listProjects",
  "GET query.getApiV1QueryReference",
  "GET query.getApiV1QuerySchema",
  "GET saved-workbench-charts.getApiV1ProjectsByProjectIdAnalyticsCharts",
  "GET saved-workbench-charts.getApiV1ProjectsByProjectIdAnalyticsChartsByChartId",
  "GET slack-connections.getApiSlackConnections",
  "GET triggers.getApiTriggers",
  "GET triggers.getApiTriggersById",
  "GET triggers.getApiTriggersByIdFires",
  "GET user-avatar.readUserAvatarBytes",
  "GET workflows.getApiWorkflows",
  "GET workflows.getApiWorkflowsById",
  "POST analytics-legacy.postApiAnalytics",
  "POST analytics.postApiAnalyticsTimeseries",
  "POST monitors.postApiMonitorsDescribeQuery",
];

type DeclaredRoute = Readonly<{
  method: string;
  operation: string;
  permission?: string;
  permissions?: readonly string[];
  access?: Readonly<{ kind?: string }>;
  credential?: string;
  servesContent?: true;
  auditExempt?: string;
  methods?: readonly string[];
}>;

type DeclaredFamily = Readonly<{
  namespace: string;
  credential: string;
  routes: readonly DeclaredRoute[];
}>;

/** Whether the route reads: every method it answers is a read, or it is a read sent as a POST. */
function readsOnly(route: DeclaredRoute): boolean {
  if (route.auditExempt === READ_SENT_AS_A_POST) return true;
  return (route.methods ?? [route.method]).every((each) => READ_METHODS.has(each.toUpperCase()));
}

/** Every installed read a staff key holding only the metadata bag is admitted to. */
function metadataKeyReads(): { name: string; servesContent: boolean }[] {
  const metadata = new Set<string>(STAFF_READER_METADATA_PERMISSIONS);
  const reads = new Map<string, boolean>();
  for (const module of processModules) {
    for (const transport of module.transports ?? []) {
      if (transport.protocol !== "rest") continue;
      const family = transport.router() as DeclaredFamily;
      for (const route of family.routes) {
        if (!KEY_DOORS.has(route.credential ?? family.credential) || !readsOnly(route)) continue;
        const asked = route.permissions ?? (route.permission ? [route.permission] : []);
        const admitted = route.access
          ? route.access.kind !== "public"
          : asked.length > 0 && asked.every((permission) => metadata.has(permission));
        if (!admitted) continue;
        reads.set(
          `${route.method.toUpperCase()} ${family.namespace}.${route.operation}`,
          route.servesContent === true,
        );
      }
    }
  }
  return [...reads].map(([name, servesContent]) => ({ name, servesContent }));
}

/** The names of the reads in one class, sorted. */
function namesOf({ servesContent }: { servesContent: boolean }): string[] {
  return metadataKeyReads()
    .filter((read) => read.servesContent === servesContent)
    .map(({ name }) => name)
    .toSorted();
}

describe("given every installed REST read a staff org:metadata key is admitted to", () => {
  describe("when each is classed by its servesContent declaration", () => {
    /** @scenario "Every read a metadata key reaches is classed as content or metadata" */
    it("declares servesContent on exactly the content reads", () => {
      expect(namesOf({ servesContent: true })).toEqual(CONTENT_ROUTES);
    });

    /** @scenario "Every read a metadata key reaches is classed as content or metadata" */
    it("leaves only reviewed metadata reads open, so a new read fails here until it is classed", () => {
      expect(namesOf({ servesContent: false })).toEqual(METADATA_ROUTES);
    });
  });
});
