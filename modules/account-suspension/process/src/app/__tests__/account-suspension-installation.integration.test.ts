/**
 * The installed module over memory twins: the Ops procedures on the api, the sweep on the
 * worker (ADR-209, decision 13).
 */
import { AccountSuspensionApi } from "@langwatch/account-suspension-contract";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { accountSuspensionProcessModule } from "../../account-suspension.module.ts";

function recordingHost(mounted: unknown[]) {
  return { mount: (_declaration: object, app: () => unknown) => void mounted.push(app()) };
}

async function boot(role: "api" | "worker") {
  const trpc: unknown[] = [];
  const runtime = await bootInstalledProcess({
    role,
    modules: [accountSuspensionProcessModule],
    config: {},
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthApi, instance: createApiFixture<AuthApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: ApiKeyApi, instance: createApiFixture<ApiKeyApi>() }),
      testPeer({ token: GatewayApi, instance: createApiFixture<GatewayApi>() }),
      testPeer({ token: AutomationApi, instance: createApiFixture<AutomationApi>() }),
      testPeer({ token: WorkflowApi, instance: createApiFixture<WorkflowApi>() }),
      testPeer({ token: AuditLogApi, instance: createApiFixture<AuditLogApi>() }),
    ],
    surface: () => ({
      hosts: { rest: recordingHost([]), trpc: recordingHost(trpc) },
      serve: () => undefined,
    }),
  });
  return { runtime, trpc };
}

describe("given a process that installed account suspension", () => {
  describe("when the api process boots", () => {
    it("mounts its tRPC procedures on the one app", async () => {
      const { runtime, trpc } = await boot("api");

      try {
        expect(trpc).toHaveLength(1);
        expect(trpc[0]).toBe(runtime.service(AccountSuspensionApi));
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the worker process boots", () => {
    /** @scenario "The sweep runs on the worker every five minutes" */
    it("composes the app with its sweep and mounts no transport", async () => {
      const { runtime, trpc } = await boot("worker");

      try {
        expect(trpc).toEqual([]);
        expect(runtime.service(AccountSuspensionApi)).toBeDefined();
      } finally {
        await runtime.stop();
      }
    });
  });
});
