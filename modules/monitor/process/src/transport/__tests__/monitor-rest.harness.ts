/**
 * The `/api/monitors` family over the REAL monitor application: memory
 * repositories, recording ports, and the process ports a mount supplies.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  bindMiddlewareContext,
  createRestRuntime,
  canonicalErrorResponse,
  projectRequestContext,
  recordProjectCredential,
  type RestConfirmationGate,
} from "@langwatch/api/rest";
import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { type MonitorApi, type MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
  FakeMonitorEvaluators,
} from "../../app/__tests__/monitor.fixture.ts";
import type { MonitorChannels } from "../../channels/monitor.channels.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { createMonitorsRest } from "../monitor.rest.ts";

/** The project every request in these suites is authenticated for. */
export const TEST_PROJECT = { id: "project-1", slug: "project-one" } as const;

/** The code a refusal names in the canonical envelope. */
export async function errorCodeOf(response: Response): Promise<string | undefined> {
  const body: { code?: string } = await response.json();

  return body.code;
}

/** The family, one application, one repository the test may seed. */
export function mountMonitorRest(
  options: {
    permits?: boolean;
    seed?: readonly MonitorWithEvaluator[];
    evaluatorConfigs?: Record<string, unknown>;
    /** Turns release_online_evaluations_editor on for the project. */
    onlineEvaluationsEditor?: boolean;
    analytics?: AnalyticsApi;
    /** The real evaluator module, in place of the evaluators double. */
    evaluatorApi?: EvaluatorApi;
    modelProviders?: ModelProviderApi;
    /** What an estimate quoted a moment ago; nothing when absent. */
    estimates?: MonitorChannels["estimates"];
    /** Which route permissions the member holds; all of them when absent. */
    holds?: (permission: string) => boolean;
    /** The key every request carries, and where its clicks are kept; a member's when absent. */
    key?: { isLangy: boolean; confirmations: RestConfirmationGate };
  } = {},
) {
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = options.onlineEvaluationsEditor ?? false;
  const repository = MemoryMonitorRepository.create({ seed: options.seed ?? [] });

  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(
      ["evaluator-1", "evaluator-2", ...Object.keys(options.evaluatorConfigs ?? {})],
      options.evaluatorConfigs,
    ),
    recoverySwitch,
    permissions: createApiFixture<AuthzApi>({
      hasProjectPermission: async () => options.permits ?? true,
    }),
    analytics: options.analytics,
    evaluatorApi: options.evaluatorApi,
    modelProviders: options.modelProviders,
    ...(options.estimates ? { estimates: options.estimates } : {}),
  });

  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    ...(options.key ? { confirmations: options.key.confirmations } : {}),
    identity: {
      authenticate: ({ permission, request }) => {
        if (options.key) {
          recordProjectCredential(request, {
            type: "apiKey",
            apiKeyId: "key-1",
            userId: "user-1",
            organizationId: "organization-1",
            ingestSourceType: null,
            ingestionTemplateId: null,
            ...(options.key.isLangy ? { isLangySessionKey: true } : {}),
            project: { ...TEST_PROJECT, teamId: "team-1" } as never,
          });
        }
        if (options.holds && !options.holds(permission)) {
          const scope = { type: "project" as const, id: TEST_PROJECT.id };
          throw new PermissionDeniedError({ permission, scope, denialReason: "no-grant" });
        }
        return {
          actor: { type: "user", id: "user-1" },
          scope: { tier: "project", id: TEST_PROJECT.id },
        };
      },
    },
  });

  const hono = runtime.mount(createMonitorsRest().router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: TEST_PROJECT.slug,
        viewerUserId: "user-1",
        actorId: "user-1",
      })),
    ],
  });

  const send = (method: string, path: string, body?: unknown) =>
    hono.fetch(
      new Request(`http://api.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  return {
    app: app as MonitorApi,
    repository,
    recoverySwitch,
    get: (path: string) => send("GET", path),
    post: (path: string, body?: unknown) => send("POST", path, body ?? {}),
    patch: (path: string, body?: unknown) => send("PATCH", path, body ?? {}),
    delete: (path: string) => send("DELETE", path),
  };
}
