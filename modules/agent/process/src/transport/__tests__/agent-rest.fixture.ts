import type { Agent, AgentApi, AgentType } from "@langwatch/agent-contract";
import type { RestCaller } from "@langwatch/api/hosting";
import {
  bindMiddlewareContext,
  createRestRuntime,
  defineMiddlewareContext,
  projectRequestContext,
  canonicalErrorResponse,
  recordProjectCredential,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { UserApi } from "@langwatch/user-contract";
import { Hono } from "hono";
/**
 * The `/api/v1/agents` family, its connect protocol and its deprecated
 * `/api/agents` alias, mounted the way `apps/api/src/features/agent/agent-rest.mount.ts`
 * mounts them: one `createRestRuntime`, one door per family, real handlers.
 */
import { z } from "zod";

import { createAgentAppFixture } from "../../app/__tests__/agent.fixture.ts";
import { createAgentConnectRest } from "../agent-connect.rest.ts";
import { agentLegacyRest } from "../agent-legacy.rest.ts";
import { createAgentRest } from "../agent.rest.ts";
import {
  CONNECT_TEST_CREDENTIAL,
  connectCredentialsContext,
} from "./agent-connect-door.fixture.ts";

// Matched by name against `agent.rest.ts`'s own (unexported) `traceparent`
// context - a mount binds a declared context by name, not by object identity.
const traceparent = defineMiddlewareContext("traceparent", z.string().nullable());

export const PROJECT_ID = "project_agents";
const PROJECT_SLUG = "agents-project";

class ForbiddenTestError extends HandledError {
  constructor() {
    super("forbidden", "Missing permission", { httpStatus: 403 });
  }
}

export async function buildAgentApps(
  options: {
    seed?: readonly Agent[];
    viewerUserId?: string | null;
    denyPermission?: string;
    /** What the service-side `agents:deploy` check answers; unset leaves it unconfigured. */
    canDeploy?: boolean;
    relayMaxPayloadMb?: number;
    /** What authz answers a write that must see inside; unset lets every key through. */
    authorizeContentPermission?: AuthzApi["authorizeContentPermission"];
  } = {},
) {
  const { canDeploy, authorizeContentPermission = async () => {} } = options;
  const { app, repositories } = createAgentAppFixture({
    users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
    permissions: createApiFixture<AuthzApi>({
      authorizeContentPermission,
      ...(canDeploy === void 0
        ? {}
        : {
            getScope: async () => ({
              type: "project",
              id: PROJECT_ID,
              teamId: "team_test",
              organizationId: "organization_test",
            }),
            can: async ({ permission }) => permission === "agents:deploy" && canDeploy,
          }),
    }),
  });
  for (const agent of options.seed ?? []) {
    await repositories.agents.create({
      id: agent.id,
      projectId: agent.projectId,
      name: agent.name,
      type: agent.type,
      config: agent.config,
      workflowId: agent.workflowId ?? void 0,
      copiedFromAgentId: agent.copiedFromAgentId ?? void 0,
      ...(agent.type === "connected"
        ? {
            identity: {
              environment: agent.environment ?? "development",
              ownerUserId: agent.ownerUserId ?? null,
              hostLabel: agent.hostLabel ?? null,
              identityKey: agent.identityKey ?? agent.id,
            },
          }
        : {}),
    });
  }

  const agents = () => app as AgentApi;
  const onError = canonicalErrorResponse;
  // Every request authenticates as the same project and person; a route's
  // declared permission is granted unless `denyPermission` names it.
  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: ({ permission, request }): RestCaller => {
        if (options.denyPermission === permission) {
          throw new ForbiddenTestError();
        }
        recordProjectCredential(request, CONNECT_TEST_CREDENTIAL);
        return {
          actor: { type: "user", id: options.viewerUserId ?? "user_test" },
          scope: { tier: "project", id: PROJECT_ID },
        };
      },
    },
  });
  const projectContext = bindMiddlewareContext(projectRequestContext, () => ({
    projectSlug: PROJECT_SLUG,
    viewerUserId: options.viewerUserId ?? null,
    actorId: "user_test",
  }));

  const hono = new Hono();
  hono.route(
    "/",
    runtime.mount(createAgentRest(options.relayMaxPayloadMb).router(), {
      app: agents,
      onError,
      middlewareContext: [
        projectContext,
        bindMiddlewareContext(traceparent, (request) => request.headers.get("traceparent") ?? null),
      ],
    }),
  );
  hono.route(
    "/",
    runtime.mount(createAgentConnectRest(options.relayMaxPayloadMb).router(), {
      app: agents,
      onError,
      middlewareContext: [connectCredentialsContext],
    }),
  );
  hono.route(
    "/",
    runtime.mount(agentLegacyRest.router(), {
      app: agents,
      onError,
      middlewareContext: [projectContext],
    }),
  );

  const send = (path: string, init?: RequestInit) => hono.request(`http://api.test${path}`, init);

  return {
    app,
    repository: repositories.agents,
    v1: send,
    legacy: send,
    connect: send,
    createAgent: async (overrides: { name?: string; type?: AgentType; config?: unknown } = {}) => {
      const response = await send("/api/v1/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: overrides.name ?? "Agent",
          type: overrides.type ?? "signature",
          config: overrides.config ?? {},
        }),
      });
      return (await response.json()) as { id: string; name: string };
    },
  };
}
