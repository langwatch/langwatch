package docsscan

import "strings"

type apiPathException struct {
	path      string
	canonical string
	file      string
}

func apiPathExceptions() []apiPathException {
	exceptions := []apiPathException{
		{path: "/api/thread/{id}"}, // Deprecated thread read, hidden by the route's OpenAPI metadata.

		// Base URLs whose children appear in the public document.
		{path: "/api/scim/v2", canonical: "/api/scim/v2/*"},
		{path: "/api/gateway/v1", canonical: "/api/gateway/v1/*"},
		{path: "/api/data-privacy", canonical: "/api/v1/data-privacy/*"},
		{path: "/api/governance/*", canonical: "/api/v1/governance/*"},

		// The legacy experiment transport mounts v3 under /api/evaluations.
		{path: "/api/evaluations/v3", canonical: "/api/v1/experiments/*"},

		// Document discovery endpoints, omitted from the documents they serve.
		{path: "/api/openapi.json"},
		{path: "/api/gateway/v1/openapi.json"},

		// Hidden collector and OTLP transports. Exporters append the signal
		// path to the /api/otel base.
		{path: "/api/collector"},
		{path: "/api/otel"},
		{path: "/api/otel/v1/traces"},
		{path: "/api/otel/v1/logs"},

		// Hidden receivers and their v1 twins in governance-ingest.rest.ts.
		{path: "/api/v1/ingest/*"},
		{path: "/api/ingest/otel/{sourceId}"},
		{path: "/api/v1/ingest/otel/{sourceId}"},
		{path: "/api/v1/ingest/webhook/{sourceId}"},

		// Private ingress prefix and signed routes in gateway-internal.rest.ts.
		{path: "/api/internal"},
		{path: "/api/internal/gateway/*"},
		{path: "/api/internal/gateway/resolve-key"},
		{path: "/api/internal/gateway/config/{virtualKeyId}"},
		{path: "/api/internal/gateway/changes"},
		{path: "/api/internal/gateway/budget-bucket-spend"},
		{path: "/api/internal/gateway/guardrail/check"},
		{path: "/api/internal/gateway/spend-commands"},
		{path: "/api/internal/gateway/realtime-sessions"},
		{path: "/api/internal/gateway/health"},

		// Better Auth sign-in, social callback and SSO connection endpoints.
		{path: "/api/auth/sign-in/email"},
		{path: "/api/auth/callback/claude"},
		{path: "/api/auth/sso/callback/{connectionId}"},
		{path: "/api/auth/sso/saml2/sp/acs/{connectionId}"},
		{path: "/api/auth/sso/refused/{connectionId}"},
		{path: "/api/auth/callback/<provider>", file: "docs/self-hosting/upgrade.mdx"},

		// API liveness and platform-health-probe.rest.ts subsystem checks.
		{path: "/api/health"},
		{path: "/api/health/langy"},
		{path: "/api/health/scenarios"},
		{path: "/api/health/collector"},

		// TrpcHost's stream mount, a declared organization procedure, and
		// the separately mounted Langy local-control WebSocket.
		{path: "/api/sse"},
		{path: "/api/trpc/organization.getAuditLogs"},
		{path: "/api/v1/langy/control/connect"},

		// github-install.rest.ts mounts both generations of these protocol routes.
		{path: "/api/v1/github/setup"},
		{path: "/api/v1/github/webhook"},
		{path: "/api/v1/github-langy/setup"},
		{path: "/api/v1/github-langy/webhook"},

		// Ops ingress prefix and the ops-key digest route.
		{path: "/api/ops", canonical: "/api/v1/ops/*"},
		{path: "/api/digest/owner-tests"},

		// These pages name routing prefixes, a resource placeholder, or
		// deliberately absent receivers while describing pull integrations.
		{path: "/api/*", file: "docs/ai-gateway/cookbooks/ci-smoke-test.mdx"},
		{path: "/api/cron", file: "docs/self-hosting/security.mdx"}, // Suggested ingress block for operator-defined jobs.
		{path: "/api/v1/governance/<resource>", canonical: "/api/v1/governance/*", file: "docs/ai-governance/api.mdx"},
		{path: "/api/v1/ingest/claude-compliance/:id", file: "docs/ai-governance/ingestion-sources/claude-compliance.mdx"},
		{path: "/api/v1/ingest/openai-compliance/:id", file: "docs/ai-governance/ingestion-sources/openai-compliance.mdx"},

		// Hostless vendor examples: Databricks serving controls, native Ollama
		// endpoints and the REST base of a GitHub Enterprise Server instance.
		{path: "/api/2.0/serving-endpoints/{name}/config:stop", file: "docs/governance/kill-switch.mdx"},
		{path: "/api/2.0/serving-endpoints/{name}/config:start", file: "docs/governance/kill-switch.mdx"},
		{path: "/api/chat", file: "docs/integration/go/integrations/ollama.mdx"},
		{path: "/api/generate", file: "docs/integration/go/integrations/ollama.mdx"},
		{path: "/api/embed", file: "docs/integration/go/integrations/ollama.mdx"},
		{path: "/api/v3", file: "docs/self-hosting/langy/github-app.mdx"},
	}

	// These dated REST families or literal v1 twins register the same
	// handlers at both paths. Keep each documented alias tied to OpenAPI.
	for _, path := range []string{
		"/api/api-keys", "/api/api-keys/{id}", "/api/graphs", "/api/grants", "/api/monitors",
		"/api/slack-connections", "/api/trigger/slack", "/api/triggers", "/api/triggers/{id}",
		"/api/triggers/{id}/disable", "/api/triggers/{id}/enable", "/api/triggers/{id}/fires",
		"/api/triggers/{id}/test-fire",
		// Scenario and suite transports, including the deprecated suites family.
		"/api/scenarios", "/api/scenarios/{id}", "/api/suites",
		"/api/simulation-runs/{scenarioRunId}", "/api/simulation-runs/batches/{batchRunId}",
		// Registry, kill-switch, SIEM and CLI transports in enterprise governance.
		"/api/governance/registry/agents", "/api/governance/registry/agents/{id}",
		"/api/governance/registry/agents/{id}/versions", "/api/governance/registry/events",
		"/api/governance/registry/ard.json", "/api/governance/registry/ard/search", "/api/governance/registry/schema",
		"/api/governance/agents/{agentId}/stop-plan", "/api/governance/agents/{agentId}/stop",
		"/api/governance/agent-stops", "/api/governance/agent-stops/{stopId}/approve",
		"/api/governance/agent-stops/{stopId}/deny", "/api/governance/agent-stops/{stopId}/restore",
		"/api/governance/agent-stops/{stopId}/retry",
		"/api/governance/ocsf/events", "/api/governance/ocsf/traces",
		"/api/governance/ocsf/audit", "/api/governance/ocsf/ingest",
		"/api/governance/ingestion-templates", "/api/auth/cli/governance/ingestion-key",
		"/api/me/usage",
		// REST transports for coding-agent usage, storage and the trace search.
		"/api/coding-agent/sessions/{sessionId}/events", "/api/files/{projectId}/{objectId}/{fileName}",
		"/api/dataset/attachments", "/api/stored-objects/uploads", "/api/traces/search",
		// Evaluation, guardrail and experiment transports.
		"/api/evaluators", "/api/evaluators/{idOrSlug}", "/api/evaluations/{evaluator}/{subpath}/evaluate",
		"/api/guardrails/{evaluator}/{subpath}/evaluate",
		"/api/experiments/{slug}/run", "/api/experiments/runs/{runId}", "/api/experiments/runs/{runId}/results",
		// Ops checkup, instance provisioning and settings transports.
		"/api/checkup", "/api/checkup/run", "/api/organizations",
		"/api/data-privacy/rules", "/api/data-privacy/projects/{projectId}/effective",
		"/api/model-providers/{provider}", "/api/model-providers/organization", "/api/model-providers/organization/{provider}",
		"/api/scim-tokens", "/api/prompts/{prompt_handle}", "/api/prompts/{prompt_handle}/versions",
	} {
		exceptions = append(exceptions, apiPathException{
			path: path, canonical: "/api/v1" + strings.TrimPrefix(path, "/api"),
		})
	}
	return exceptions
}
