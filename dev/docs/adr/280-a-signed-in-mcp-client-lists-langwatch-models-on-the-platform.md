# ADR-280: A signed-in MCP client lists LangWatch models on the platform and is offered no organization tool

**Date:** 2026-12-24

**Status:** Accepted (issue #11017). Builds on [ADR-276](./276-the-models-playground-runs-through-the-models-door.md) decision 1 (`models:call` is who may run LangWatch models) and the architecture record's hosted MCP sign-in ruling (an access token is "the person, capped at that project").

> One line: a person signed in to the hosted MCP server lists the LangWatch models and their prices on **`GET /api/gateway/v1/langwatch-models`**, asked **`models:call` at the token's project**, live; tools that act on the **whole organization** (credits, projects, API keys, ingestion templates) are **not offered** to that person's session.

## Context

- After an OAuth sign-in the hosted MCP server runs every tool on the person's access token (`lw_at_`, `modules/hosted-mcp/process/src/services/mcp-caller-auth.service.ts`, `resolveCaller`).
- `platform_list_models` sent that token to the gateway's `/v1/models`. The gateway resolves licence tokens and `sk-lw-` keys and reads anything else as a virtual key, so it answered 401 `invalid_api_key` (`modules/gateway/process/src/services/gateway-internal-key-resolution.service.ts`, `answerResolveKey`).
- Every session got the same 126 tools. For a person, 17 of them always failed: `platform_list_models` (above), `platform_get_credits` (organization reach, which an access token never holds, `modules/auth/process/src/services/api-key-holds.service.ts`), the five project tools and three API key tools (organization door, organization keys only), and seven ingestion template tools, refused at call time.
- The record caps an access token at its project, and a project-locked hosted MCP session never reaches the organization tier (`enterprise/modules/governance/process/src/app/governance.app.ts`, `cliTokenDoor`).

## Decision

1. **The list is the platform's for a person.** `GET /api/gateway/v1/langwatch-models`, in the gateway module, on the API key door with `.withPermission("models:call")` at the caller's own reach. An access token is asked the person's project role at every request, never one kept from sign-in. The answer is the list a project's managed model key is served (`langwatchModelsBundleWire` over `LANGWATCH_HOSTED_MODELS`), in the gateway's `/v1/models` shape, and empty while `release_langwatch_models_api` is off for the organization. Rejected: teaching the gateway's key resolution to accept access tokens (an access token could then spend money on the gateway, which a list does not need).
2. **An API key keeps the gateway.** The MCP client asks the platform only for an `lw_at_` bearer; an API key still calls `/v1/models`, so what the gateway serves that key stays the one answer for it.
3. **Organization tools are not offered to a person.** `createMcpServer({ caller: "person" })` never registers the tools in `ORGANIZATION_TOOLS` (`mcp/typescript/src/create-mcp-server.ts`); the hosted session passes `person` when its bearer resolved to a person. Governance registers its template tools only for a key session. Rejected: an organization-reach opt-in that asks the person's `organization:view` for the credits balance (it contradicts the project cap and the `cliTokenDoor` refusal); a description note on a tool that still always fails.

## Invariants

| invariant                                                      | how                                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A person without `models:call` lists nothing                   | the door refuses 403 before the handler; route and door unit tests                                                             |
| A removed person is refused with the token they signed in with | the role is read on every ask; door unit test removes the grant between two asks                                               |
| No other organization is reached                               | the organization and project come from the token's record, never a header; door unit test names another organization's project |
| An expired token is refused                                    | the token read refuses 401 before any permission; door unit test                                                               |
| A person is offered no organization-wide tool                  | tools/list on a person's session, MCP and hosted unit tests                                                                    |

## Gates

| path           | reversible? | blast radius                                        | gate                                                                                                      |
| -------------- | ----------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| the list route | yes         | small: a read of public prices, `models:call` asked | route integration test, door refusal tests, before and after capture on a local stack with a real sign-in |
| the tool list  | yes         | small: fewer tools for a signed-in person           | tools/list tests per caller, capture of the tool list before and after                                    |

## Consequences

- Positive: `platform_list_models` works for every OAuth client, ChatGPT included; a signed-in client never sees a tool it cannot use.
- Negative: a signed-in person cannot read the credit balance over MCP. Reaching it needs an amendment of the project cap, which this ADR does not make.
