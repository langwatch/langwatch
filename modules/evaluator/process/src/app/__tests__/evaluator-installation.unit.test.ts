import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AnnotationApi } from "@langwatch/annotation-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { type SecretHandle, SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { isDeclaredMigrationStep } from "@langwatch/upgrade/step";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { evaluatorProcessModule } from "../../evaluator.module.ts";

/** The install has no OpenAI key of its own. */
const resolver = SecretsResolver.over(SecretsChain.start({ environment: {} }).withEnv());

/** Every host answers with the app its transport was handed, so the test can compare instances. */
function recordingHost(mounted: unknown[]) {
  return { mount: (_declaration: object, app: () => unknown) => void mounted.push(app()) };
}

function installed() {
  return {
    modules: [evaluatorProcessModule],
    config: { evaluator: { publicBaseUrl: undefined, isSaas: false } },
    stores: memoryStores(),
    secrets: (owner: string, declared: readonly SecretHandle<unknown>[]) =>
      resolver.scopeTo(owner, declared),
    peers: [
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: AuditLogApi, instance: createApiFixture<AuditLogApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({ token: WorkflowApi, instance: createApiFixture<WorkflowApi>() }),
      testPeer({ token: ModelProviderApi, instance: createApiFixture<ModelProviderApi>() }),
      testPeer({ token: MonitorApi, instance: createApiFixture<MonitorApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({ token: FeatureFlagApi, instance: createApiFixture<FeatureFlagApi>() }),
      testPeer({ token: AnnotationApi, instance: createApiFixture<AnnotationApi>() }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: GatewayApi, instance: createApiFixture<GatewayApi>() }),
    ],
  };
}

async function bootEvaluator() {
  const rest: unknown[] = [];
  const trpc: unknown[] = [];
  const runtime = await bootInstalledProcess({
    ...installed(),
    role: "api",
    surface: () => ({
      hosts: { rest: recordingHost(rest), trpc: recordingHost(trpc) },
      serve: () => undefined,
    }),
  });

  return { runtime, rest, trpc };
}

describe("evaluator installation", () => {
  describe("when the evaluator module boots in the api role", () => {
    /** @scenario "A process composes one evaluator capability" */
    it("hands its REST and tRPC doors the one evaluator service the process answers by token", async () => {
      const { runtime, rest, trpc } = await bootEvaluator();

      try {
        const service = runtime.module(evaluatorProcessModule).provided;

        expect(rest).toHaveLength(1);
        expect(trpc).toHaveLength(1);
        expect(rest[0]).toBe(service);
        expect(trpc[0]).toBe(service);
      } finally {
        await runtime.stop();
      }
    });

    /** @scenario "A process composes one evaluator capability" */
    it("builds no repository or database client in either transport", () => {
      const transportDirectory = join(import.meta.dirname, "..", "..", "transport");
      const sources = ["evaluator.rest.ts", "evaluator.trpc.ts"].map((file) =>
        readFileSync(join(transportDirectory, file), "utf8"),
      );

      for (const source of sources) {
        expect(source).not.toMatch(/from\s+"[^"]*(repositor|prisma|clickhouse)[^"]*"/i);
      }
    });
  });

  describe("when the evaluator module boots in the worker role", () => {
    /** @scenario "The evaluator module declares the move as an organization tenant step" */
    it("declares evaluator:move-to-engines as an automatic organization tenant step", async () => {
      const runtime = await bootInstalledProcess({ ...installed(), role: "worker" });

      try {
        expect(runtime.migrationSteps(isDeclaredMigrationStep)).toContainEqual(
          expect.objectContaining({
            id: "evaluator:move-to-engines",
            kind: "tenant",
            mode: "background",
            tenants: "organization",
            runsAutomaticallyOnSelfHosted: true,
            enrolledAutomatically: true,
            requiresOperatorConfirmation: false,
            needsOldWritersGone: true,
            reopensForNewProject: true,
          }),
        );
      } finally {
        await runtime.stop();
      }
    });
  });
});
