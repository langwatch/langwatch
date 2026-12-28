# ADR-280: A signed-in MCP client lists LangWatch models on the platform and is offered no organization tool

**Date:** 2026-12-24

**Status:** Accepted (issue #11017). Builds on [ADR-276](./276-the-models-playground-runs-through-the-models-door.md) decision 1 (`models:call` is who may run LangWatch models) and the architecture record's hosted MCP sign-in ruling (an access token is "the person, capped at that project").

> One line: a person signed in to the hosted MCP server lists the LangWatch models and their prices on **`GET /api/gateway/v1/langwatch-models`**, asked **`models:call` at the token's project**, live; tools that act on the **whole organization** (credits, projects, API keys, ingestion templates) are **not offered** to that person's session, and no session is offered a tool that always fails for its kind of caller.

## Context

- After an OAuth sign-in the hosted MCP server runs every tool on the person's access token (`lw_at_`, `modules/hosted-mcp/process/src/services/mcp-caller-auth.service.ts`, `resolveCaller`).
- `platform_list_models` sent that token to the gateway's `/v1/models`. The gateway resolves licence tokens and `sk-lw-` keys and reads anything else as a virtual key, so it answered 401 `invalid_api_key` (`modules/gateway/process/src/services/gateway-internal-key-resolution.service.ts`, `answerResolveKey`).
- Every session got the same 126 tools. For a person, 17 of them always failed: `platform_list_models` (above), `platform_get_credits` (organization reach, which an access token never holds, `modules/auth/process/src/services/api-key-holds.service.ts`), the five project tools and three API key tools (organization door, organization keys only), and seven ingestion template tools, refused at call time. A key session had its own: five template writes and three ingestion key tools answered `AUTH_REQUIRED` to every key.
- The record caps an access token at its project, and a project-locked hosted MCP session never reaches the organization tier (`enterprise/modules/governance/process/src/app/governance.app.ts`, `cliTokenDoor`).

## Decision

1. **The list is the platform's for a person.** `GET /api/gateway/v1/langwatch-models`, in the gateway module, on the API key door with `.withPermission("models:call")` at the caller's own reach. An access token is asked the person's project role at every request, never one kept from sign-in. The answer is the list a project's managed model key is served (`langwatchModelListWire` over `LANGWATCH_HOSTED_MODELS`), in exactly the gateway's `/v1/models` shape (`object: "list"`, each model `object: "model"` with `created: 0`, `owned_by` and `pricing`, no aliases; the config bundle keeps its own wire type), and empty while `release_langwatch_models_api` is off for the organization. Rejected: teaching the gateway's key resolution to accept access tokens (an access token could then spend money on the gateway, which a list does not need).
2. **An API key keeps the gateway, except on the hosted server.** A local MCP server asks the platform only for an `lw_at_` bearer; an API key still calls `/v1/models`, so what the gateway serves that key stays the one answer for it. A hosted session asks the platform for every bearer, with the session's project, so a key reaching several projects is asked in the one its session opened with (see Revisions).
3. **Each caller is offered only the tools it can use.** `createMcpServer({ caller })` leaves out the tools in `TOOLS_REFUSED_TO[caller]` (`mcp/typescript/src/create-mcp-server.ts`): a person (`person`) is not offered the organization key tools or the credits; a project's own key on the hosted server (`projectKey`) is not offered the organization key tools, `platform_list_models` (the gateway takes only an API key) or the personal insight reads; a local server, or the hosted server with an API key made in Settings (`apiKey`, issue 11024), offers every tool, each answered by the API as that key in the session's project. The hosted session passes `person` whenever its bearer is an access token, so a person who did not resolve is never handed a key's tools (and is offered no governance tool), and runs each tool with the session's project. Calling a model stays the gateway's and needs an API key: the tool description and its answer to an access token say so. Rejected: an organization-reach opt-in that asks the person's `organization:view` for the credits balance (it contradicts the project cap and the `cliTokenDoor` refusal); a description note on a tool that still always fails.

4. **Each governance tool goes only where it can work.** A key session is offered the ingestion template `list` and `get` reads; a signed-in session the person's own ingestion key tools (asked the person's organization role); the five template writes (admin list, create, update OTTL rules, clone, archive) are offered to no session, since each needs both a person and the organization and a signed-in session is capped at its project (the same cap item 3 rests on). Templates are authored in the console or over REST.

## Invariants

| invariant                                                      | how                                                                                                                                                                                     |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A person without `models:call` lists nothing                   | the door refuses 403 before the handler; route and door unit tests                                                                                                                      |
| A removed person is refused with the token they signed in with | the role is read on every ask; door unit test removes the grant between two asks                                                                                                        |
| No other organization is reached                               | the organization and project come from the token's record, never a header; door unit test names another organization's project                                                          |
| An expired token is refused                                    | the token read refuses 401 before any permission; door unit test                                                                                                                        |
| A person is offered no organization-wide tool                  | tools/list on a person's session, MCP and hosted unit tests                                                                                                                             |
| No session lists a tool that always fails for it               | a walk calls every tool each kind of session lists against the routes the published access policies refuse it (`caller-tool-walk.unit.test.ts`); governance unit and installation tests |

## Gates

| path           | reversible? | blast radius                                        | gate                                                                                                      |
| -------------- | ----------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| the list route | yes         | small: a read of public prices, `models:call` asked | route integration test, door refusal tests, before and after capture on a local stack with a real sign-in |
| the tool list  | yes         | small: fewer tools for a signed-in person           | tools/list tests per caller, capture of the tool list before and after                                    |

## Consequences

- Positive: `platform_list_models` lists the models for every OAuth client, ChatGPT included. A signed-in client is not offered the organization tools listed above, and every tool it is offered still answers to the person's own permissions (a Viewer is offered `platform_list_models` and told it needs `models:call`).
- Negative: `platform_get_credits` is not offered to a signed-in person, so they cannot read the credit balance over MCP; the template writes are not offered over MCP at all. Reaching it needs an amendment of the project cap, which this ADR does not make.

## Revisions

- 2026-12-27: the hosted server resolves an API key made in Settings as the REST door does and offers it the `apiKey` tool set (issue 11024); governance's in-process template reads ask the key what their REST routes ask (`aiTools:view` to list, `aiTools:manage` by id) on every call.
- 2026-12-27: on the hosted server `platform_list_models` asks the platform route for an API key too, in the session's project, so a key that needed `X-Project-Id` is not offered a tool that always fails (item 2). The template reads are not offered to a key the REST door serves only behind its staff gate, and the by-id read refuses a key no person owns, as its route does.
