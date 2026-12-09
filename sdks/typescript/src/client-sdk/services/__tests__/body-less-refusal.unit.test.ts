/**
 * Every SDK service refused with a 403 that carries no error body (tasks#1132): its error keeps
 * the status, so the CLI document reads missing access, not a network fault or a lapsed sign-in.
 */
import { readCliErrorDocument } from "@langwatch/handled-error/langwatch-handled-error";
import createClient from "openapi-fetch";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readCommandError, renderErrorAsJson } from "@/cli/utils/errorOutput";
import type { paths } from "@/internal/generated/openapi/api-client";

import { AgentsApiError, AgentsApiService } from "../agents/agents-api.service";
import {
  AnalyticsApiError,
  AnalyticsApiService,
  type AnalyticsTimeseriesBody,
} from "../analytics/analytics-api.service";
import { AnnotationsApiError, AnnotationsApiService } from "../annotations/annotations-api.service";
import { ApiKeysApiError, ApiKeysApiService } from "../api-keys/api-keys-api.service";
import { ChartsApiError, ChartsApiService } from "../charts/charts-api.service";
import { DashboardsApiError, DashboardsApiService } from "../dashboards/dashboards-api.service";
import { EvaluatorsApiError } from "../evaluators/errors";
import { EvaluatorsApiService } from "../evaluators/evaluators-api.service";
import {
  ExperimentsApiService,
  ExperimentsApiServiceError,
} from "../experiments/experiments-api.service";
import {
  GatewayBudgetsApiError,
  GatewayBudgetsApiService,
} from "../gateway-budgets/gateway-budgets-api.service";
import { GrantsApiError, GrantsApiService } from "../grants/grants-api.service";
import { GraphsApiError, GraphsApiService } from "../graphs/graphs-api.service";
import { GroupsApiError, GroupsApiService } from "../groups/groups-api.service";
import {
  ModelDefaultsApiError,
  ModelDefaultsApiService,
} from "../model-defaults/model-defaults-api.service";
import {
  ModelProvidersApiError,
  ModelProvidersApiService,
} from "../model-providers/model-providers-api.service";
import { MonitorsApiError, MonitorsApiService } from "../monitors/monitors-api.service";
import { OnboardingApiError, OnboardingApiService } from "../onboarding/onboarding-api.service";
import {
  OrganizationApiError,
  OrganizationApiService,
} from "../organization/organization-api.service";
import {
  OrganizationsAdminApiError,
  OrganizationsAdminApiService,
} from "../organizations-admin/organizations-admin-api.service";
import { ProjectsApiError, ProjectsApiService } from "../projects/projects-api.service";
import { QueryApiError, QueryApiService } from "../query/query-api.service";
import {
  RoleBindingsApiError,
  RoleBindingsApiService,
} from "../role-bindings/role-bindings-api.service";
import { RolesApiError, RolesApiService } from "../roles/roles-api.service";
import { ScenariosApiError } from "../scenarios/errors";
import { ScenariosApiService } from "../scenarios/scenarios-api.service";
import { ScimTokensApiError, ScimTokensApiService } from "../scim-tokens/scim-tokens-api.service";
import { SecretsApiError, SecretsApiService } from "../secrets/secrets-api.service";
import {
  SimulationRunsApiError,
  SimulationRunsApiService,
} from "../simulation-runs/simulation-runs-api.service";
import {
  SpendEventsApiError,
  SpendEventsApiService,
} from "../spend-events/spend-events-api.service";
import { SuitesApiError, SuitesApiService } from "../suites/suites-api.service";
import { TeamsApiError, TeamsApiService } from "../teams/teams-api.service";
import { TracesApiError, TracesApiService } from "../traces/traces-api.service";
import { TriggersApiError, TriggersApiService } from "../triggers/triggers-api.service";
import {
  VirtualKeysApiError,
  VirtualKeysApiService,
} from "../virtual-keys/virtual-keys-api.service";
import { WebhooksApiError, WebhooksApiService } from "../webhooks/webhooks-api.service";
import { WorkflowsApiError, WorkflowsApiService } from "../workflows/workflows-api.service";

const ENDPOINT = "https://langwatch.test";
const API_KEY = "sk-lw-test";

/**
 * A refusal with no error body, fresh per request since a body reads once. "zero-length" is the
 * answer openapi-fetch reads as `{ error: undefined }`, not as an empty string.
 */
type RefusalBody = null | "" | "zero-length";
const refusal = (body: RefusalBody) => async () =>
  body === "zero-length"
    ? new Response(null, { status: 403, headers: { "Content-Length": "0" } })
    : new Response(body, { status: 403 });

/** The typed client the generated-client services take, answering every request with `body`. */
const apiClientRefusing = (body: RefusalBody) => ({
  langwatchApiClient: createClient<paths>({ baseUrl: ENDPOINT, fetch: refusal(body) }),
});

/** Raw-fetch services send through the global `fetch`, read at call time. */
const rawFetchRefusing = (body: RefusalBody) => {
  vi.stubGlobal("fetch", vi.fn(refusal(body)));
  return { endpoint: ENDPOINT, apiKey: API_KEY };
};

interface ServiceCase {
  service: string;
  errorClass: abstract new (...args: never[]) => Error;
  call: (body: RefusalBody) => Promise<unknown>;
}

const cases: ServiceCase[] = [
  {
    service: "agents",
    errorClass: AgentsApiError,
    call: (body) => new AgentsApiService(apiClientRefusing(body)).list(),
  },
  {
    service: "analytics",
    errorClass: AnalyticsApiError,
    call: (body) =>
      new AnalyticsApiService(apiClientRefusing(body)).timeseries({} as AnalyticsTimeseriesBody),
  },
  {
    service: "annotations",
    errorClass: AnnotationsApiError,
    call: (body) => new AnnotationsApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "api-keys",
    errorClass: ApiKeysApiError,
    call: (body) => new ApiKeysApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "charts (a delete that answers with no body on success)",
    errorClass: ChartsApiError,
    call: (body) =>
      new ChartsApiService({ ...apiClientRefusing(body), projectId: "proj_1" }).delete("chart_1"),
  },
  {
    service: "dashboards",
    errorClass: DashboardsApiError,
    call: (body) => new DashboardsApiService(apiClientRefusing(body)).list(),
  },
  {
    service: "evaluators",
    errorClass: EvaluatorsApiError,
    call: (body) => new EvaluatorsApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "experiments",
    errorClass: ExperimentsApiServiceError,
    call: (body) => new ExperimentsApiService(apiClientRefusing(body)).getRunStatus("run_1"),
  },
  {
    service: "gateway-budgets",
    errorClass: GatewayBudgetsApiError,
    call: (body) => new GatewayBudgetsApiService(rawFetchRefusing(body)).listPage(),
  },
  {
    service: "grants",
    errorClass: GrantsApiError,
    call: (body) => new GrantsApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "graphs",
    errorClass: GraphsApiError,
    call: (body) => new GraphsApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "groups",
    errorClass: GroupsApiError,
    call: (body) => new GroupsApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "model-defaults",
    errorClass: ModelDefaultsApiError,
    call: (body) => new ModelDefaultsApiService(rawFetchRefusing(body)).getSnapshot(),
  },
  {
    service: "model-providers",
    errorClass: ModelProvidersApiError,
    call: (body) => new ModelProvidersApiService(apiClientRefusing(body)).list(),
  },
  {
    service: "monitors",
    errorClass: MonitorsApiError,
    call: (body) => new MonitorsApiService(rawFetchRefusing(body)).getAll(),
  },
  {
    service: "onboarding",
    errorClass: OnboardingApiError,
    call: (body) => new OnboardingApiService(rawFetchRefusing(body)).getGuidedState(),
  },
  {
    service: "organization",
    errorClass: OrganizationApiError,
    call: (body) => new OrganizationApiService(rawFetchRefusing(body)).get(),
  },
  {
    service: "organizations-admin",
    errorClass: OrganizationsAdminApiError,
    call: (body) => {
      const { endpoint } = rawFetchRefusing(body);
      return new OrganizationsAdminApiService({ endpoint, instanceKey: "instance-key" }).list();
    },
  },
  {
    service: "projects",
    errorClass: ProjectsApiError,
    call: (body) => new ProjectsApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "query",
    errorClass: QueryApiError,
    call: (body) => new QueryApiService(apiClientRefusing(body)).reference(),
  },
  {
    service: "role-bindings",
    errorClass: RoleBindingsApiError,
    call: (body) => new RoleBindingsApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "roles",
    errorClass: RolesApiError,
    call: (body) => new RolesApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "scenarios",
    errorClass: ScenariosApiError,
    call: (body) => new ScenariosApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "scim-tokens",
    errorClass: ScimTokensApiError,
    call: (body) => new ScimTokensApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "secrets",
    errorClass: SecretsApiError,
    call: (body) =>
      new SecretsApiService({ ...rawFetchRefusing(body), projectId: "proj_1" }).getAll(),
  },
  {
    service: "simulation-runs",
    errorClass: SimulationRunsApiError,
    call: (body) => new SimulationRunsApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "spend-events",
    errorClass: SpendEventsApiError,
    call: (body) => new SpendEventsApiService(rawFetchRefusing(body)).listPage({ from: 0, to: 1 }),
  },
  {
    service: "suites",
    errorClass: SuitesApiError,
    call: (body) => new SuitesApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "teams",
    errorClass: TeamsApiError,
    call: (body) => new TeamsApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "traces",
    errorClass: TracesApiError,
    call: (body) => new TracesApiService(apiClientRefusing(body)).facets(),
  },
  {
    service: "triggers",
    errorClass: TriggersApiError,
    call: (body) => new TriggersApiService(apiClientRefusing(body)).getAll(),
  },
  {
    service: "virtual-keys",
    errorClass: VirtualKeysApiError,
    call: (body) => new VirtualKeysApiService(rawFetchRefusing(body)).listPage(),
  },
  {
    service: "webhooks",
    errorClass: WebhooksApiError,
    call: (body) => new WebhooksApiService(rawFetchRefusing(body)).list(),
  },
  {
    service: "workflows",
    errorClass: WorkflowsApiError,
    call: (body) => new WorkflowsApiService(apiClientRefusing(body)).getAll(),
  },
];

/** The CLI's machine document for a thrown error, as `--format json` prints it. */
const documentFor = (error: unknown) => {
  const read = readCliErrorDocument(renderErrorAsJson(readCommandError(error)));
  if (read.kind !== "error") throw new Error("no CLI error document was rendered");
  return read.error;
};

describe("given the platform refuses an SDK service's request with a 403 and no error body", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // `null` is a response with no body at all; "" is the empty body a real server sends.
  describe.each([
    { bodyLabel: "no body", body: null },
    { bodyLabel: "an empty body", body: "" },
    { bodyLabel: "a zero Content-Length", body: "zero-length" },
  ] as const)("when the response carries $bodyLabel", ({ body }) => {
    /** @scenario "Every SDK service reads a refusal it could not read as missing access" */
    it.each(cases)(
      "$service reads as missing access, never a network fault or a lapsed sign-in",
      async ({ errorClass, call }) => {
        const error = await call(body).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(errorClass);
        const document = documentFor(error);
        const advice = (document.suggestions ?? []).join(" ");
        expect(document.code).toBe("forbidden");
        expect(document.httpStatus).toBe(403);
        expect(advice).not.toBe("");
        expect(advice).not.toMatch(/log ?in|sign in|re-authenticate/i);
        expect(advice).not.toMatch(/network|reachable/i);
      },
    );
  });
});
