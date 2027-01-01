/**
 * The installed module over memory twins in both roles: one app behind the REST and tRPC
 * transports, the door and the gate bound as middleware, the expiry sweep on the worker.
 */
import { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { CodingAgentApi } from "@langwatch/coding-agent-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { DigestApi } from "@langwatch/enterprise-digest-contract";
import { EnterpriseGatewayApi } from "@langwatch/enterprise-gateway-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { ExperimentApi } from "@langwatch/experiment-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { LangyApi } from "@langwatch/langy-contract";
import { LogApi } from "@langwatch/log-contract";
import { MetricApi } from "@langwatch/metric-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OpsApi } from "@langwatch/ops-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { PromptApi } from "@langwatch/prompt-contract";
import { ScenarioApi } from "@langwatch/scenario-contract";
import { StaffAccessApi } from "@langwatch/staff-access-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TopicApi } from "@langwatch/topic-contract";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { staffAccessProcessModule } from "../../staff-access.module.ts";

function recordingHost(mounted: unknown[]) {
  return { mount: (_declaration: object, app: () => unknown) => void mounted.push(app()) };
}

async function boot(role: "api" | "worker") {
  const rest: unknown[] = [];
  const trpc: unknown[] = [];
  const runtime = await bootInstalledProcess({
    role,
    modules: [staffAccessProcessModule],
    config: { "staff-access": { publicBaseUrl: "https://app.langwatch.test" } },
    stores: memoryStores(),
    peers: [
      testPeer({
        token: OpsApi,
        instance: createApiFixture<OpsApi>({ offersCloudOps: () => false }),
      }),
      testPeer({
        token: FeatureFlagApi,
        instance: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      }),
      testPeer({ token: AuthApi, instance: createApiFixture<AuthApi>() }),
      testPeer({
        token: AccountSuspensionApi,
        instance: createApiFixture<AccountSuspensionApi>(),
      }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: ApiKeyApi, instance: createApiFixture<ApiKeyApi>() }),
      testPeer({ token: AuditLogApi, instance: createApiFixture<AuditLogApi>() }),
      testPeer({ token: NotificationService, instance: createApiFixture<NotificationService>() }),
      testPeer({ token: CodingAgentApi, instance: createApiFixture<CodingAgentApi>() }),
      testPeer({ token: GatewayApi, instance: createApiFixture<GatewayApi>() }),
      testPeer({
        token: EnterpriseGatewayApi,
        instance: createApiFixture<EnterpriseGatewayApi>(),
      }),
      testPeer({ token: ModelProviderApi, instance: createApiFixture<ModelProviderApi>() }),
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
      testPeer({ token: LogApi, instance: createApiFixture<LogApi>() }),
      testPeer({ token: MetricApi, instance: createApiFixture<MetricApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({ token: EvaluationApi, instance: createApiFixture<EvaluationApi>() }),
      testPeer({ token: BillingApi, instance: createApiFixture<BillingApi>() }),
      testPeer({ token: LangyApi, instance: createApiFixture<LangyApi>() }),
      testPeer({ token: InstantEvalApi, instance: createApiFixture<InstantEvalApi>() }),
      testPeer({ token: ScenarioApi, instance: createApiFixture<ScenarioApi>() }),
      testPeer({ token: MonitorApi, instance: createApiFixture<MonitorApi>() }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: DataRetentionApi, instance: createApiFixture<DataRetentionApi>() }),
      testPeer({ token: ExperimentApi, instance: createApiFixture<ExperimentApi>() }),
      testPeer({ token: TopicApi, instance: createApiFixture<TopicApi>() }),
      testPeer({ token: EvaluatorApi, instance: createApiFixture<EvaluatorApi>() }),
      testPeer({ token: PromptApi, instance: createApiFixture<PromptApi>() }),
      testPeer({ token: WorkflowApi, instance: createApiFixture<WorkflowApi>() }),
      testPeer({ token: DatasetApi, instance: createApiFixture<DatasetApi>() }),
      testPeer({ token: AutomationApi, instance: createApiFixture<AutomationApi>() }),
      testPeer({ token: DigestApi, instance: createApiFixture<DigestApi>() }),
    ],
    surface: () => ({
      hosts: { rest: recordingHost(rest), trpc: recordingHost(trpc) },
      serve: () => undefined,
    }),
  });
  return { runtime, rest, trpc };
}

describe("given a process that installed staff access", () => {
  describe("when the api process boots", () => {
    it("mounts its REST and tRPC transports on the one app and stays hidden while off", async () => {
      const { runtime, rest, trpc } = await boot("api");

      try {
        const app = runtime.service(StaffAccessApi);
        expect(runtime.module(staffAccessProcessModule).provided).toBe(app);
        expect(rest.length).toBeGreaterThan(0);
        expect(trpc.length).toBeGreaterThan(0);
        for (const mounted of [...rest, ...trpc]) expect(mounted).toBe(app);
        await expect(app.overview({ actor: { type: "user", id: "user_1" } })).rejects.toMatchObject(
          { code: "not_found" },
        );
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the worker process boots", () => {
    it("composes the app and sweeps with nothing to audit", async () => {
      const { runtime, rest, trpc } = await boot("worker");

      try {
        expect(rest).toEqual([]);
        expect(trpc).toEqual([]);
        await expect(
          runtime.service(StaffAccessApi).sweepExpiredSessions({ at: Date.now() }),
        ).resolves.toEqual({ audited: 0 });
      } finally {
        await runtime.stop();
      }
    });
  });
});
