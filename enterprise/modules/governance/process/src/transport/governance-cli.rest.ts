// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The CLI governance plane under `/api/auth/cli`. The plan is asked before the permission and
 * both refusals keep main's CLI body, written by the CLI token door (Q31).
 */
import { anyAuthenticated } from "@langwatch/api/access";
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import {
  GovernanceRestApi,
  governanceCliBudgetStatusAnswers,
  governanceCliBootstrapAnswers,
  governanceCliBudgetOverviewAnswers,
  governanceCliPersonalProjectAnswers,
  governanceCliProjectKeyGoneAnswers,
  governanceCliVirtualKeyAnswers,
  governanceCliIngestionSourcesAnswers,
  governanceCliIngestionSourceEventsAnswers,
  governanceCliIngestionSourceHealthAnswers,
  governanceCliGovernanceStatusAnswers,
  governanceCliIngestionTemplatesAnswers,
  governanceCliIngestionKeyAnswers,
  governanceCliIngestionKeysAnswers,
  governanceCliIngestionKeyStateAnswers,
  governanceCliKeyLookupParamsSchema,
  governanceCliSourceEventsQuerySchema,
  governanceCliSourceParamsSchema,
  governanceCliSourcesQuerySchema,
  governanceCliSessionSchema,
} from "@langwatch/enterprise-governance-contract";

const JSON_MEDIA_TYPE = "application/json";
const CLI_DOOR = anyAuthenticated({
  reason:
    "the CLI bearer is one user's device session; every route answers for that user's own seat and the minting routes refuse an inactive seat",
});

export const governanceCliRest = defineRestRouter(GovernanceRestApi)
  .withNamespace("governance-cli")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("literal", { v1Twin: true })
  .withCredential("cli_token", { session: governanceCliSessionSchema })
  .get("/api/auth/cli/budget/status", "readCliBudgetStatus")
  .withAccess(CLI_DOOR)
  .responds(governanceCliBudgetStatusAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliBudgetStatus({ actor, session, organizationId: scope.id }),
  )
  .get("/api/auth/cli/bootstrap", "readCliBootstrap")
  .withAccess(CLI_DOOR)
  .responds(governanceCliBootstrapAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliBootstrapRead({ actor, session, organizationId: scope.id }),
  )
  .get("/api/auth/cli/budget-overview", "readCliBudgetOverview")
  .withAccess(CLI_DOOR)
  .responds(governanceCliBudgetOverviewAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliBudgetOverview({ actor, session, organizationId: scope.id }),
  )
  .get("/api/auth/cli/personal-project", "readCliPersonalProject")
  .withAccess(CLI_DOOR)
  .responds(governanceCliPersonalProjectAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliPersonalProject({ actor, session, organizationId: scope.id }),
  )
  // The deleted project-key door answers 410 so old CLIs upgrade (Alex, 2026-10-01). Remove
  // after a few releases. Old CLIs print only `error_description`, so the body keeps their shape.
  .post("/api/auth/cli/project-key", "readCliProjectKey")
  .keepsRecords()
  .withoutAudit("gone, writes nothing")
  .withRawBody("text", { mediaType: JSON_MEDIA_TYPE })
  .withAccess(CLI_DOOR)
  .responds(governanceCliProjectKeyGoneAnswers)
  .handle(() => ({
    status: 410 as const,
    body: {
      error: "gone",
      error_description:
        "This version of the LangWatch CLI is too old to log in to a project. Run: npm i -g langwatch@latest",
    },
  }))
  .post("/api/auth/cli/virtual-key", "issueCliVirtualKey")
  .keepsRecords()
  // Issues a personal virtual key, as the tRPC issuePersonal: held under review (ADR-223).
  .mintsCredential()
  .withAudit("governance.issueCliVirtualKey")
  .withRawBody("text", { mediaType: JSON_MEDIA_TYPE })
  .withAccess(CLI_DOOR)
  .responds(governanceCliVirtualKeyAnswers)
  .handle(({ app, actor, session, scope, raw }) =>
    app.cliVirtualKey({ actor, session, organizationId: scope.id, raw }),
  )
  .get("/api/auth/cli/governance/ingest/sources", "listCliIngestionSources")
  .withQuery(governanceCliSourcesQuerySchema)
  .withPermission("ingestionSources:view")
  .withEntitlement("enterprise", { feature: "INGESTION_SOURCES", before: "permission" })
  .responds(governanceCliIngestionSourcesAnswers)
  .handle(({ app, actor, session, scope, input }) =>
    app.cliIngestionSources({
      actor,
      session,
      organizationId: scope.id,
      includeArchived: input.include_archived,
    }),
  )
  .get("/api/auth/cli/governance/ingest/sources/:sourceId/events", "listCliIngestionSourceEvents")
  .withParams(governanceCliSourceParamsSchema)
  .withQuery(governanceCliSourceEventsQuerySchema)
  .withPermission("activityMonitor:view")
  .withEntitlement("enterprise", { feature: "ACTIVITY_MONITOR", before: "permission" })
  .responds(governanceCliIngestionSourceEventsAnswers)
  .handle(({ app, actor, session, scope, input }) =>
    app.cliIngestionSourceEvents({
      actor,
      session,
      organizationId: scope.id,
      sourceId: input.sourceId,
      limit: input.limit,
      beforeIso: input.before_iso,
    }),
  )
  // A source's health is an activity-monitor read, like its events and the console's
  // sourceHealthMetrics, so the plan refusal names the same feature as the permission.
  .get("/api/auth/cli/governance/ingest/sources/:sourceId/health", "readCliIngestionSourceHealth")
  .withParams(governanceCliSourceParamsSchema)
  .withPermission("activityMonitor:view")
  .withEntitlement("enterprise", { feature: "ACTIVITY_MONITOR", before: "permission" })
  .responds(governanceCliIngestionSourceHealthAnswers)
  .handle(({ app, actor, session, scope, input }) =>
    app.cliIngestionSourceHealth({
      actor,
      session,
      organizationId: scope.id,
      sourceId: input.sourceId,
    }),
  )
  .get("/api/auth/cli/governance/status", "readCliGovernanceStatus")
  .withAccess(CLI_DOOR)
  .withEntitlement("enterprise", { feature: "INGESTION_SOURCES" })
  .responds(governanceCliGovernanceStatusAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliGovernanceStatus({ actor, session, organizationId: scope.id }),
  )
  .get("/api/auth/cli/governance/ingestion-templates", "listCliIngestionTemplates")
  .withAccess(CLI_DOOR)
  .responds(governanceCliIngestionTemplatesAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliIngestionTemplates({ actor, session, organizationId: scope.id }),
  )
  .post("/api/auth/cli/governance/ingestion-key", "mintCliIngestionKey")
  .keepsRecords()
  .mintsCredential()
  .withAudit("governance.mintCliIngestionKey")
  .withRawBody("text", { mediaType: JSON_MEDIA_TYPE })
  .withAccess(CLI_DOOR)
  .responds(governanceCliIngestionKeyAnswers)
  .handle(({ app, actor, session, scope, raw }) =>
    app.cliIngestionKey({ actor, session, organizationId: scope.id, raw }),
  )
  .get("/api/auth/cli/governance/ingestion-keys", "listCliIngestionKeys")
  .withAccess(CLI_DOOR)
  .responds(governanceCliIngestionKeysAnswers)
  .handle(({ app, actor, session, scope }) =>
    app.cliIngestionKeys({ actor, session, organizationId: scope.id }),
  )
  .get("/api/auth/cli/governance/ingestion-keys/:lookup_id", "readCliIngestionKeyState")
  .withParams(governanceCliKeyLookupParamsSchema)
  .withAccess(CLI_DOOR)
  .responds(governanceCliIngestionKeyStateAnswers)
  .handle(({ app, actor, session, scope, input }) =>
    app.cliIngestionKeyState({
      actor,
      session,
      organizationId: scope.id,
      lookupId: input.lookup_id,
    }),
  )
  .build();
