# Real-user MCP dogfood — Claude Code provisions governance via MCP only

> **Why this exists**: PR #3524 ships the LangWatch governance MCP toolset
> (Ask B-MCP at 7639b6c2b + audit-uniform 66fd35162 + dev proxy fix
> 82375478e). The fixture-track is locked via `mcp-client-probe.ts` against
> the running stack. The real-user track — the one rchaves explicitly
> asked for, "Claude Code agent provisions virtual keys + budgets +
> anomaly rules + ingestion-source OTTL via MCP only, no UI clicks" — is
> what this runbook walks through. Closes the agent-end-to-end gate from
> `specs/ai-gateway/governance/governance-api-cli-mcp-coverage.feature`
> @governance-mcp.

## Prerequisites

- `make dev` running (or `make dev-scenarios`) — both Vite (FRONTEND_PORT
  default 5560) and the API (FRONTEND_PORT + 1000 = 6560) up. The Vite
  proxy at vite.config.ts forwards `/mcp`, `/sse`, `/messages`,
  `/oauth/*`, `/.well-known/oauth-*` from 5560 to the API port — so
  external MCP clients hit the canonical 5560.
- Claude Code CLI installed (`claude --version`).
- Logged in as a user that is org ADMIN with a RoleBinding on the org
  scope (post-alexis 0614a16c6 — see
  `feedback_test_seed_rolebinding_for_admin_perms.md`). For local dev,
  the seed populates rogerio@langwatch.ai with the right combo.

## Step 1: Add the LangWatch MCP server to Claude Code

Each governance tool is offered only to the session kind that can use it
(ADR-280, `docs/ai-governance/mcp.mdx`): a project API key session gets the
ingestion template `list` and `get` reads, a signed-in session gets the
person's own ingestion key tools, and no session gets the template writes.

```bash
# Template reads: a project API key as the bearer.
claude mcp add langwatch http://localhost:5560/mcp --header "Authorization: Bearer <projectApiKey>"
# Your own ingestion keys: add it without a header and sign in when the client asks.
claude mcp add langwatch-me http://localhost:5560/mcp
```

`claude mcp list` confirms both servers are connected; it lists servers, not
their tools. Count the tools in each server's tool view (`/mcp` in Claude Code,
then pick the server) or with a `tools/list` request: two
`governance_ingestion_templates_*` tools on the key server and three
`governance_ingestion_keys_*` tools on the signed-in one.

## Step 2: Template reads (project API key session)

> "Use the LangWatch governance MCP tools to list the ingestion templates
> on my org, then show me one of them."

Claude Code should call `governance_ingestion_templates_list`, then
`governance_ingestion_templates_get` with `id: <template-id>`. Neither
returns the OTTL source: a template's OTTL rules are organization
configuration, read by `aiTools:manage` through the console's admin
catalogue or `GET /api/v1/governance/ingestion-templates/:id`. Read tools
emit no audit rows.

## Step 3: Template writes are not offered over MCP

Neither session lists `governance_ingestion_templates_admin_list`, `_create`,
`_update_ottl_rules`, `_clone_from_platform` or `_archive`. A signed-in MCP
session is capped at the one project it was approved for and cannot reach the
organization's templates; a key session has no person to author them. Clone,
edit and archive templates in the console or over the REST API.

## Step 4: Mint, list and revoke your own ingestion key (signed-in session)

> "Mint an ingestion key for me for the cursor template and print the ik-lw- token."

Claude Code calls `governance_ingestion_keys_mint` with `source_type` and
`template_id`. The `ik-lw-` token is shown once. Then
`governance_ingestion_keys_list` shows it and `governance_ingestion_keys_revoke`
with its `api_key_id` retires it.

**Verify**: an `ingestionKey.mint` and an `ingestionKey.revoke` audit row with
`metadata.surface = 'mcp'`.

## Step 5: Report back

- The two tools the key server lists and the three the signed-in server lists, from each server's tool view.
- The mint and revoke audit rows with `surface=mcp` from Step 4.

If anything diverges, compare it with `docs/ai-governance/mcp.mdx`, the
contract of record.

---

## Cross-references

- The fixture-fast-loop equivalent of this runbook (no OAuth, project-apiKey
  Bearer only — read tools + AUTH_REQUIRED negative case) was
  `scripts/dogfood/governance/mcp-client-probe.ts` in the platform monolith. It
  did not survive the split; nothing replaces it yet.
- The service-layer audit-uniform regression (asserts metadata.surface=mcp on
  create + install) likewise has no successor in the new layout. The governance
  MCP tools themselves now live in
  `enterprise/modules/governance/process/src/transport/api-mcp/governance-tools.api.ts`,
  mounted by `apps/api/src/features/mcp/hosted-mcp.mount.ts`.
- `feedback_fixtures_dont_replace_real_user_dogfood.md` — rchaves nudge
  memory; this runbook is the real-user-track companion to the probe.
- `feedback_tsx_watch_no_auto_reload_on_git_pull.md` — if the tools
  appear missing in `claude mcp list`, the docker app container may be
  running stale code. `docker restart wise-mixing-zebra-app-1` and
  re-verify.
