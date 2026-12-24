// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * `/api/governance/registry`: the organisation's agent registry, its change feed, its ARD v0.91
 * view and its settings, read with an organisation API key holding `governance:view` on an
 * Enterprise plan. Spec: enterprise/modules/governance/specs/agent-registry.feature
 */
import {
  canonicalBaseResponses,
  canonicalNotFoundResponses,
  canonicalUnprocessableResponses,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import { deriveKeyPrincipal } from "@langwatch/authz-contract";
import {
  agentRegistryDetailResponseSchema,
  agentRegistryEntrySchema,
  agentRegistryEventSchema,
  agentRegistryEventsQuerySchema,
  agentRegistryEventsResponseSchema,
  agentRegistryListQuerySchema,
  agentRegistryListResponseSchema,
  agentRegistryParamsSchema,
  agentRegistrySchemaResponseSchema,
  agentRegistrySettingsResponseSchema,
  agentRegistrySettingsSchema,
  ardManifestSchema,
  ardSearchRequestSchema,
  ardSearchResponseSchema,
  GovernanceRestApi,
} from "@langwatch/enterprise-governance-contract";
import { z } from "zod";

const TAGS = ["Governance / Agent Registry"];

const registrySchemas = {
  entry: z.toJSONSchema(agentRegistryEntrySchema, { target: "draft-2020-12" }),
  event: z.toJSONSchema(agentRegistryEventSchema, { target: "draft-2020-12" }),
};

export const agentRegistryRest = defineRestRouter(GovernanceRestApi)
  .withNamespace("governance-registry")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("organization")
  // The prefix is shared with `/api/governance`, so each route names its whole path.
  .withAddressing("literal", { v1Twin: true })

  .get("/api/governance/registry/agents", "listRegistryAgents")
  .withCredential("organization", { key: true })
  .withQuery(agentRegistryListQuerySchema)
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistryListResponseSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistryAgents",
    summary: "List the organisation's agent registry",
    tags: TAGS,
    description:
      "Every agent LangWatch sees for the organisation: agents defined in its projects, agents a governance source listed (Databricks Genie, Copilot Studio, AWS Bedrock, Google Vertex AI, an ARD registry) and agents its traces name in `gen_ai.agent.name`. Ordered by last change, oldest first; pass `next_cursor` back as `cursor`. `updated_since` returns only entries changed at or after that instant. `posture` returns only `governed`, `shadow` or `dormant` entries.",
    responses: { ...canonicalBaseResponses, ...canonicalUnprocessableResponses },
  })
  .handle(({ app, input, scope, key }) =>
    app.listRegistryAgents({
      organizationId: scope.id,
      reader: deriveKeyPrincipal(key),
      limit: input.limit,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.updated_since ? { updatedSince: input.updated_since } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.posture ? { posture: input.posture } : {}),
    }),
  )

  .get("/api/governance/registry/agents/:agentId", "getRegistryAgent")
  .withCredential("organization", { key: true })
  .withParams(agentRegistryParamsSchema)
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistryDetailResponseSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistryAgentsById",
    summary: "Get one registry agent",
    tags: TAGS,
    description:
      "One agent with its endpoints, model configuration, system instructions, tools with JSON Schema parameters, owner and registry version. An id outside the organisation is a 404 `agent_registry_entry_not_found`.",
    responses: {
      ...canonicalBaseResponses,
      ...canonicalUnprocessableResponses,
      ...canonicalNotFoundResponses,
    },
  })
  .handle(async ({ app, input, scope, key }) => ({
    data: await app.getRegistryAgent({
      organizationId: scope.id,
      reader: deriveKeyPrincipal(key),
      id: input.agentId,
    }),
  }))

  .get("/api/governance/registry/agents/:agentId/versions", "listRegistryAgentVersions")
  .withCredential("organization", { key: true })
  .withParams(agentRegistryParamsSchema)
  .withQuery(agentRegistryEventsQuerySchema)
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistryEventsResponseSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistryAgentsByIdVersions",
    summary: "List one registry agent's versions",
    tags: TAGS,
    description:
      "The change events recorded for the agent, oldest first, one page at a time. Each carries `from_version`, `to_version` and the entry as it stood at `to_version`. Pass `next_cursor` back as `cursor` for the next page; it is null on the last page.",
    responses: {
      ...canonicalBaseResponses,
      ...canonicalUnprocessableResponses,
      ...canonicalNotFoundResponses,
    },
  })
  .handle(({ app, input, scope, key }) =>
    app.listRegistryAgentVersions({
      organizationId: scope.id,
      reader: deriveKeyPrincipal(key),
      id: input.agentId,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      limit: input.limit,
    }),
  )

  .get("/api/governance/registry/events", "listRegistryEvents")
  .withCredential("organization", { key: true })
  .withQuery(agentRegistryEventsQuerySchema)
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistryEventsResponseSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistryEvents",
    summary: "Read the registry change feed",
    tags: TAGS,
    description:
      "The organisation's registry events in order: `governance.agent.registered`, `.versioned`, `.tool_deprecated`, `.removed` and `.flagged_shadow`. Pass the last `sequence` read as `cursor`; the same events are pushed to webhook endpoints subscribed to `governance.agent.*`.",
    responses: { ...canonicalBaseResponses, ...canonicalUnprocessableResponses },
  })
  .handle(({ app, input, scope, key }) =>
    app.listRegistryEvents({
      organizationId: scope.id,
      reader: deriveKeyPrincipal(key),
      limit: input.limit,
      ...(input.cursor ? { after: input.cursor } : {}),
    }),
  )

  .get("/api/governance/registry/schema", "getRegistrySchema")
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistrySchemaResponseSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistrySchema",
    summary: "Get the registry's JSON Schemas",
    tags: TAGS,
    description:
      "JSON Schema (draft 2020-12) documents for one registry entry and one change event, for validating what the REST routes, the ARD manifest and the webhooks return.",
    responses: { ...canonicalBaseResponses },
  })
  .handle(() => registrySchemas)

  .get("/api/governance/registry/ard.json", "getRegistryArdManifest")
  .withCredential("organization", { key: true })
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(ardManifestSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistryArdManifest",
    summary: "Get the registry as an ARD manifest",
    tags: TAGS,
    description:
      "The organisation's active agents, the 1,000 changed most recently, as an Agentic Resource Discovery (ARD v0.91) manifest. Each entry has a `urn:air:<host>:<organization id>:agent:<id>` identifier, type `application/agent-card+json` and the registry entry inline as `data`.",
    responses: { ...canonicalBaseResponses },
  })
  .handle(({ app, scope, key }) =>
    app.getRegistryArdManifest({ organizationId: scope.id, reader: deriveKeyPrincipal(key) }),
  )

  .post("/api/governance/registry/ard/search", "searchRegistryArd")
  .keepsRecords()
  .withoutAudit("a read over the registry sent as a POST, as ARD defines search")
  .withCredential("organization", { key: true })
  .withInput(ardSearchRequestSchema)
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(ardSearchResponseSchema)
  .withDocs({
    operationId: "postApiGovernanceRegistryArdSearch",
    summary: "Search the registry (ARD search)",
    tags: TAGS,
    description:
      "ARD `POST /search`: `query.text` is matched against names, capabilities, descriptions, instructions and tools; `query.filter` keys are term paths (`tags`, `capabilities`, `data.source`, `data.shadow`), values within a key are OR-ed and keys AND-ed. Results carry a 0 to 100 relevance `score`. Searches the 1,000 active agents changed most recently. Federation is not performed.",
    responses: { ...canonicalBaseResponses, ...canonicalUnprocessableResponses },
  })
  .handle(({ app, input, scope, key }) =>
    app.searchRegistryArd({
      organizationId: scope.id,
      reader: deriveKeyPrincipal(key),
      request: input,
    }),
  )

  .get("/api/governance/registry/settings", "getRegistrySettings")
  .withPermission("governance:view")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistrySettingsResponseSchema)
  .withDocs({
    operationId: "getApiGovernanceRegistrySettings",
    summary: "Get the registry settings",
    tags: TAGS,
    description:
      "The organisation's dormancy window: the days without a trace after which a listed agent reads as `dormant`. 30 until the organisation saves another value.",
    responses: { ...canonicalBaseResponses },
  })
  .handle(async ({ app, scope }) => ({
    data: await app.getRegistrySettings({ organizationId: scope.id }),
  }))

  .put("/api/governance/registry/settings", "saveRegistrySettings")
  .keepsRecords()
  .withAudit("governanceRegistry.saveSettings")
  .withInput(agentRegistrySettingsSchema)
  .withPermission("ingestionSources:manage")
  .withEntitlement("enterprise", { feature: "AGENT_REGISTRY" })
  .withOutput(agentRegistrySettingsResponseSchema)
  .withDocs({
    operationId: "putApiGovernanceRegistrySettings",
    summary: "Save the registry settings",
    tags: TAGS,
    description:
      "Sets the organisation's dormancy window, 1 to 365 days. The next reconcile applies it to every listed agent. Needs `ingestionSources:manage`.",
    responses: { ...canonicalBaseResponses, ...canonicalUnprocessableResponses },
  })
  .handle(async ({ app, input, scope }) => ({
    data: await app.saveRegistrySettings({
      organizationId: scope.id,
      dormantAfterDays: input.dormant_after_days,
    }),
  }))
  .build();
