/**
 * Every installed route an admin keeps on a personal project (ADR-272), with why it shows nothing
 * from inside, and every change that asks only to look. A new one fails here until it is reviewed.
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import type { TrpcProcedureRequest, TrpcRouterDeclaration } from "@langwatch/api/trpc";
import {
  PERSONAL_PROJECT_KEPT_PERMISSIONS,
  PERSONAL_PROJECT_VIEWER_PERMISSIONS,
} from "@langwatch/authz-contract";
import { moduleApi, type TrpcContract } from "@langwatch/module";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { processModules } from "../process-modules.generated.ts";

/** Asks `project:view` as well in a closed personal project. */
const ASKS_PROJECT_VIEW = [
  "PATCH agents.updateAgent",
  "POST agents.createAgent",
  "PUT agents.replaceAgent",
  "DELETE stored-objects.deleteStoredObject",
  "POST stored-objects.confirmStoredObjectUpload",
  "POST stored-objects.createStoredObjectUpload",
  "pinnedTrace.pin",
  "pinnedTrace.unpin",
  "storedObjects.confirmUpload",
  "storedObjects.createUpload",
];

/** Asks `traces:view` as well in a closed personal project. */
const ASKS_TRACES_VIEW = [
  "traceRemoval.archive",
  "traceRemoval.requestErasure",
  "traceRemoval.restore",
];

/** Decides where the owner's prompts go: the owner's alone, whatever permission the asker holds. */
const OWNER_ONLY = [
  "DELETE model-defaults.deleteApiModelDefaultsById",
  "PATCH gateway.patchApiGatewayV1VirtualKeysById",
  "POST model-defaults.postApiModelDefaults",
  "PUT model-defaults.putApiModelDefaultsById",
  "PUT model-providers.putApiModelProvidersByProvider",
  "modelProvider.codexApplyCodingDefaults",
  "modelProvider.codexSignInPoll",
  "modelProvider.codexSignInStart",
  "modelProvider.delete",
  "modelProvider.deleteDefaultModelsConfig",
  "modelProvider.saveDefaultModelsConfig",
  "modelProvider.setFeatureOverrideForScope",
  "modelProvider.setRoleAssignmentForScope",
  "modelProvider.testConnection",
  "modelProvider.update",
  "modelProvider.validateApiKey",
  "modelProvider.validateKeyWithCustomUrl",
  "virtualKeys.update",
];

/** Answers with the rows, and leaves the details of a closed project out of them. */
const LEAVES_DETAILS_OUT = ["organization.getAuditLogs"];

/** Settings, limits, membership, counts, or sending: answers with nothing from the project. */
const ANSWERS_NO_CONTENT = [
  "DELETE data-privacy.deleteDataPrivacyRule",
  "DELETE gateway.deleteApiGatewayV1BudgetsById",
  "DELETE teams.archiveTeam",
  "DELETE teams.removeTeamMember",
  "GET gateway.getApiGatewayV1Budgets",
  "GET gateway.getApiGatewayV1BudgetsById",
  "GET gateway.getApiGatewayV1VirtualKeys",
  "GET gateway.getApiGatewayV1VirtualKeysById",
  "GET gateway.getApiGatewayV1VirtualKeysByIdSpend",
  "GET teams.getTeam",
  "GET teams.listTeamMembers",
  "GET teams.listTeamProjects",
  "GET teams.listTeams",
  "PATCH gateway.patchApiGatewayV1BudgetsById",
  "PATCH projects.updateProject",
  "PATCH teams.updateTeam",
  "POST api-keys.createFullAccessApiKey",
  "POST api-keys.createIngestionApiKey",
  "POST demo.runHotelBot",
  "POST events.trackEvent",
  "POST gateway.postApiGatewayV1Budgets",
  "POST gateway.postApiGatewayV1BudgetsByIdReset",
  "POST gateway.postApiGatewayV1VirtualKeysByIdDisable",
  "POST gateway.postApiGatewayV1VirtualKeysByIdEnable",
  "POST gateway.postApiGatewayV1VirtualKeysByIdRevoke",
  "POST gateway.postApiGatewayV1VirtualKeysByIdRotate",
  "POST onboarding.postApiOnboardingGuidedPathComplete",
  "POST onboarding.postApiOnboardingGuidedStart",
  "POST teams.addTeamMember",
  "POST teams.createTeam",
  "POST track-event-legacy.trackEventLegacyAlias",
  "PUT data-privacy.putDataPrivacyRule",
  "dataPrivacy.removeForOrganizationScope",
  "dataPrivacy.removeForScope",
  "dataPrivacy.setForOrganizationScope",
  "dataPrivacy.setForScope",
  "dataPrivacy.turnOnPiiRedaction",
  "dataRetention.applyScopeRetentionToStoredData",
  "dataRetention.getStoredPastRetention",
  "dataRetention.killMutation",
  "dataRetention.previewScopeRemoval",
  "dataRetention.removeForScope",
  "dataRetention.setForScope",
  "dataRetention.triggerRetroactiveUpdate",
  "gatewayBudgets.archive",
  "gatewayBudgets.create",
  "gatewayBudgets.get",
  "gatewayBudgets.groupTargets",
  "gatewayBudgets.list",
  "gatewayBudgets.listForProject",
  "gatewayBudgets.reset",
  "gatewayBudgets.update",
  "gatewaySpendEvents.list",
  "gatewayUsage.langwatchModels",
  "gatewayUsage.summary",
  "gatewayUsage.summaryForVirtualKey",
  "integrationsChecks.getCheckStatus",
  "llmModelCost.createOrUpdate",
  "llmModelCost.delete",
  "project.getLegacyKeyStatus",
  "project.legacyKeys",
  "project.revokeProjectApiKey",
  "project.update",
  "share.countTraceShares",
  "share.revokeAllTraceShares",
  "team.archiveById",
  "team.removeMember",
  "team.update",
  "topics.triggerTopicClustering",
  // By person, not by trace: how many traces, and the record of an erasure request.
  "traceRemoval.getErasureRequest",
  "traceRemoval.listErasureRequests",
  "traceRemoval.listTracesByUser",
  "traceRemoval.requestUserErasure",
  "traceRemoval.retryErasure",
  "virtualKeys.applicableBudgets",
  "virtualKeys.disable",
  "virtualKeys.enable",
  "virtualKeys.get",
  "virtualKeys.list",
  "virtualKeys.revoke",
  "virtualKeys.rotate",
  "virtualKeys.spendThisMonth",
];

const REVIEWED = [
  ...ASKS_PROJECT_VIEW,
  ...ASKS_TRACES_VIEW,
  ...OWNER_ONLY,
  ...LEAVES_DETAILS_OUT,
  ...ANSWERS_NO_CONTENT,
];

/** Changes the project, so it asks a second time, and the right to look is not an answer. */
const REFUSED_TO_LOOKING = [
  "POST prompt-playground.promptExecute",
  // A view the project shares; a person's own view is hers.
  "savedViews.create",
  "savedViews.delete",
  "savedViews.rename",
  "savedViews.reorder",
  "slackIntegration.create",
  "slackIntegration.delete",
  "slackIntegration.update",
];

/** Stores what is the asker's own: her inbox, stars, enrolment, key or place on the page. */
const STORES_THE_ASKERS_OWN = [
  "apiKey.mintDocsSessionKey",
  "boards.reorderStars",
  "boards.star",
  "boards.unstar",
  "featureFlag.setExperimentEnrolment",
  "insights.archive",
  "insights.file",
  "insights.keep",
  "insights.markSeen",
  "insights.postpone",
  "insights.turnOffBoardDailyRun",
  "presence.cursor",
  "presence.leave",
  "presence.update",
];

/** A read that is sent as a change, or a question whose answer is stored nowhere. */
const STORES_NOTHING = [
  "POST analytics-legacy.postApiAnalytics",
  "POST analytics.postApiAnalyticsTimeseries",
  "POST export-traces.downloadTraceExport",
  "POST scenario-run-export.downloadScenarioRunExport",
  "POST trace-legacy.searchLegacyTraces",
  "POST traces.searchTraces",
  "analytics.lwql.query",
  "analytics.savedWorkbenchCharts.run",
  "datasetRecord.download",
  "evaluations.warmupLambda",
  "instantEval.classifySearch",
  "monitors.isNameAvailable",
  "traces.aiAction",
  "traces.aiQuery",
  "traces.getAllForDownload",
  "traces.routeSearch",
  "translate.translate",
];

const REVIEWED_FOR_LOOKING = [...REFUSED_TO_LOOKING, ...STORES_THE_ASKERS_OWN, ...STORES_NOTHING];

type DeclaredTransport = Readonly<{ protocol: string }>;

type DeclaredFamily = Readonly<{
  namespace: string;
  routes: readonly Readonly<{
    method: string;
    operation: string;
    permission?: string;
    permissions?: readonly string[];
    permissionBy?: unknown;
    furtherPermissions?: readonly unknown[];
    permissionsWhenPresent?: unknown;
    access?: unknown;
  }>[];
}>;

const declaresRestRouter = (
  transport: DeclaredTransport,
): transport is DeclaredTransport & { router: () => DeclaredFamily } =>
  transport.protocol === "rest" && "router" in transport;

const declaresTrpcRouter = (
  transport: DeclaredTransport,
): transport is TrpcRouterDeclaration<unknown, TrpcContract> =>
  transport.protocol === "trpc" && "router" in transport;

const ONE_IS_ENOUGH = ["permission-by-input", "permission-any", "service-authorized"];
const PERMISSION = /^[a-zA-Z]+:[a-zA-Z]+$/;

const permissionsIn = (declared: unknown): string[] => {
  if (typeof declared === "string") return PERMISSION.test(declared) ? [declared] : [];
  if (typeof declared !== "object" || declared === null) return [];
  return Object.values(declared).flatMap(permissionsIn);
};

/** Whether the right to look is enough for one thing a route asks. */
function isOpenToLooking(declared: unknown): boolean {
  const permissions = permissionsIn(declared);
  const isViewed = (permission: string) => PERSONAL_PROJECT_VIEWER_PERMISSIONS.has(permission);
  const isEnough =
    typeof declared === "object" &&
    declared !== null &&
    "kind" in declared &&
    ONE_IS_ENOUGH.includes(String(declared.kind));
  return isEnough ? permissions.some(isViewed) : permissions.every(isViewed);
}

/** Whether a declared access names a kept permission, in whichever form it names them. */
function namesKeptPermission(declared: unknown): boolean {
  if (typeof declared === "string") return PERSONAL_PROJECT_KEPT_PERMISSIONS.has(declared);
  if (typeof declared !== "object" || declared === null) return false;
  return Object.values(declared).some(namesKeptPermission);
}

type DeclaredRoute = Readonly<{
  name: string;
  changes: boolean;
  /** Each thing a call must pass, and apart from them what only some calls must. */
  asked: readonly unknown[];
  askedOfSome?: unknown;
}>;

/** Every route of these transports, with all it declares about who may call it. */
function routesOf(transports: readonly DeclaredTransport[]): DeclaredRoute[] {
  const found: DeclaredRoute[] = [];
  const record = (request: TrpcProcedureRequest<object>) => {
    const { procedure: name, member, access, furtherPermissions } = request;
    const changes = member.kind === "mutation";
    found.push({ name, changes, asked: [access, ...(furtherPermissions ?? [])] });
    return request;
  };
  for (const transport of transports) {
    if (declaresTrpcRouter(transport)) {
      transport.router({ procedure: record, router: (routes) => routes }, () => {
        throw new Error("the recording runtime binds no application");
      });
    } else if (declaresRestRouter(transport)) {
      const { namespace, routes } = transport.router();
      for (const route of routes) {
        const { permission, permissions, permissionBy, access } = route;
        const { furtherPermissions, permissionsWhenPresent } = route;
        const method = route.method.toUpperCase();
        found.push({
          name: `${method} ${namespace}.${route.operation}`,
          changes: method !== "GET",
          asked: [permission, permissions, permissionBy, access, ...(furtherPermissions ?? [])],
          askedOfSome: permissionsWhenPresent,
        });
      }
    }
  }
  return found;
}

const namesOf = (routes: readonly DeclaredRoute[]) =>
  [...new Set(routes.map(({ name }) => name))].toSorted();

/** Every route of these transports that names a kept permission. */
const keptRoutesOf = (transports: readonly DeclaredTransport[]) =>
  namesOf(
    routesOf(transports).filter(({ asked, askedOfSome }) =>
      namesKeptPermission([...asked, askedOfSome]),
    ),
  );

const unreviewed = (transports: readonly DeclaredTransport[]) =>
  keptRoutesOf(transports).filter((name) => !REVIEWED.includes(name));

/** Every route sent as a change that the right to look inside is enough to call. */
const changesOpenToLooking = (transports: readonly DeclaredTransport[]) =>
  namesOf(
    routesOf(transports).filter(({ changes, asked }) => {
      const naming = asked.filter((declared) => permissionsIn(declared).length > 0);
      return changes && naming.length > 0 && naming.every(isOpenToLooking);
    }),
  );

const installed = processModules.flatMap((module): DeclaredTransport[] => [
  ...(module.transports ?? []),
]);

describe("given every installed route that names a permission an admin keeps", () => {
  /** @scenario "PP13c A route that asks only for a kept permission is reviewed first" */
  it("has each of them reviewed, so a new one fails here by its name", () => {
    expect(unreviewed(installed)).toEqual([]);
  });

  /** @scenario "PP13c A route that asks only for a kept permission is reviewed first" */
  it("reviews no route that is gone, and none twice", () => {
    expect(REVIEWED.toSorted()).toEqual(keptRoutesOf(installed));
  });

  /** @scenario "PP13c A route that asks only for a kept permission is reviewed first" */
  it("names a route nobody has reviewed", () => {
    interface PlantedApi {
      read(): Promise<{ text: string }>;
    }
    const planted = defineRestRouter(moduleApi<PlantedApi>()("project"))
      .withNamespace("planted")
      .withVersion(MANAGEMENT_API_VERSION)
      .withCredential("project")
      .get("/", "readPlanted")
      .withPermission("project:update")
      .withOutput(z.object({ text: z.string() }))
      .handle(({ app }) => app.read())
      .build();

    expect(unreviewed([...installed, planted])).toEqual(["GET planted.readPlanted"]);
  });
});

describe("given every installed route sent as a change that asks only to look", () => {
  /** @scenario "PP55c A route that asks only to look and changes something is reviewed first" */
  it("has each of them reviewed, and reviews none that is gone", () => {
    expect(REVIEWED_FOR_LOOKING.toSorted()).toEqual(changesOpenToLooking(installed));
  });

  /** @scenario "PP55c A route that asks only to look and changes something is reviewed first" */
  it("names a route nobody has reviewed, unless it asks for more than looking", () => {
    interface PlantedApi {
      change(): Promise<{ text: string }>;
    }
    const planted = (namespace: string) =>
      defineRestRouter(moduleApi<PlantedApi>()("project"))
        .withNamespace(namespace)
        .withVersion(MANAGEMENT_API_VERSION)
        .withCredential("project")
        .post("/", "change");
    const output = z.object({ text: z.string() });
    const looking = planted("looking")
      .withPermission("traces:view")
      .withoutAudit("planted for this test")
      .withoutConfirmation("planted for this test")
      .withOutput(output)
      .handle(({ app }) => app.change())
      .build();
    const changing = planted("changing")
      .withPermission(["traces:view", "project:update"])
      .withoutAudit("planted for this test")
      .withoutConfirmation("planted for this test")
      .withOutput(output)
      .handle(({ app }) => app.change())
      .build();

    expect(changesOpenToLooking([looking, changing])).toEqual(["POST looking.change"]);
  });
});
