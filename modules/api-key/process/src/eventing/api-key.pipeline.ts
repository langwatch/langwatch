/**
 * Two hourly sweeps retire credentials nothing else revokes: an abandoned sandbox,
 * run or Langy session key, and a stale CLI login key with its ingest keys. Built
 * against the installing graph's own store and app, so each reap prunes and revokes through it.
 */

import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { ApiKeyModule } from "../app/api-key.app.ts";
import type { ApiKeyRepositories } from "../repositories/api-key.repositories.ts";
import { AgentSandboxKeyReapService } from "../services/agent-sandbox-key-reap.service.ts";
import { CliLoginKeyReapService } from "../services/cli-login-key-reap.service.ts";
import { LangySessionKeyReapService } from "../services/langy-session-key-reap.service.ts";
import { WorkflowRunKeyReapService } from "../services/workflow-run-key-reap.service.ts";
import {
  type AgentSandboxKeyReapDeps,
  runAgentSandboxKeyReap,
} from "./agent-sandbox-key-reap.intent.ts";
import {
  AGENT_SANDBOX_KEY_REAP_INITIAL_STATE,
  AGENT_SANDBOX_KEY_REAP_INTERVAL_MS,
  AGENT_SANDBOX_KEY_REAP_PROCESS_NAME,
  agentSandboxKeyReapStateSchema,
  agentSandboxKeyReapSchema,
  agentSandboxKeyReapWake,
} from "./agent-sandbox-key-reap.process.ts";
import { type CliLoginKeyReapDeps, runCliLoginKeyReap } from "./cli-login-key-reap.intent.ts";
import {
  CLI_LOGIN_KEY_REAP_INITIAL_STATE,
  CLI_LOGIN_KEY_REAP_INTERVAL_MS,
  CLI_LOGIN_KEY_REAP_PROCESS_NAME,
  cliLoginKeyReapStateSchema,
  cliLoginKeyReapSchema,
  cliLoginKeyReapWake,
} from "./cli-login-key-reap.process.ts";

export const apiKeyEventing = defineEventingModule({
  pipeline: "agent_sandbox_maintenance",
  build: ({ repositories, app, processStore }: EventingSetup<ApiKeyRepositories, ApiKeyModule>) => {
    const reap = AgentSandboxKeyReapService.create({ sweep: app });
    const workflowRunReap = WorkflowRunKeyReapService.create({ sweep: app });
    const langySessionReap = LangySessionKeyReapService.create({ sweep: app });
    const loginKeyReap = CliLoginKeyReapService.create({
      repository: repositories.apiKeys,
      revoke: ({ id, organizationId, userId }) =>
        app.revoke({
          id,
          organizationId,
          callerUserId: userId,
          callerIsAdmin: true,
          cause: "expired",
        }),
    });
    return buildAgentSandboxMaintenancePipeline({
      sandboxKeyReap: {
        reap: async () => {
          const count =
            (await reap.reap()) + (await workflowRunReap.reap()) + (await langySessionReap.reap());
          await app.releaseRecentlyRevokedGrants({ now: nowInstant() });
          return count;
        },
        deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
      },
      cliLoginKeyReap: {
        reap: () => loginKeyReap.reap(),
        deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
      },
    });
  },
});

interface AgentSandboxMaintenancePipelineDeps {
  sandboxKeyReap: AgentSandboxKeyReapDeps;
  /** The hourly sweep over CLI login keys whose session ran out. */
  cliLoginKeyReap: CliLoginKeyReapDeps;
}

// Credential maintenance the API-key feature owns end to end: the system keys a run or a Langy turn
// left behind, and the CLI login key a device session stopped refreshing. Neither is retired by
// anything else, so both are scheduled sweeps rather than event-driven. No events; costs nothing
// beyond scheduled wake.
function buildAgentSandboxMaintenancePipeline({
  sandboxKeyReap,
  cliLoginKeyReap,
}: AgentSandboxMaintenancePipelineDeps): StaticPipelineDefinition<never> {
  return definePipeline({
    name: "agent_sandbox_maintenance",
    aggregate: defineAggregate({
      // `global`, like the other maintenance pipelines: this one appends no
      // events, and the sweep spans every tenant by design.
      type: "global",
    }),
  })
    .withEvents([])
    .withProcessManager(AGENT_SANDBOX_KEY_REAP_PROCESS_NAME, (pm) =>
      pm
        .state(agentSandboxKeyReapStateSchema, AGENT_SANDBOX_KEY_REAP_INITIAL_STATE)
        .schedule({ everyMs: AGENT_SANDBOX_KEY_REAP_INTERVAL_MS })
        .onWake(agentSandboxKeyReapWake)
        .intent("reap", agentSandboxKeyReapSchema, runAgentSandboxKeyReap(sandboxKeyReap))
        // Three bounded UPDATEs, then one authz release per revoked key that still holds
        // grants. A release that fails throws, and the retry finds the key again.
        .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3 }),
    )
    .withProcessManager(CLI_LOGIN_KEY_REAP_PROCESS_NAME, (pm) =>
      pm
        .state(cliLoginKeyReapStateSchema, CLI_LOGIN_KEY_REAP_INITIAL_STATE)
        .schedule({ everyMs: CLI_LOGIN_KEY_REAP_INTERVAL_MS })
        .onWake(cliLoginKeyReapWake)
        .intent("reap", cliLoginKeyReapSchema, runCliLoginKeyReap(cliLoginKeyReap))
        // One bounded read, then a revoke per elapsed key with its cascade.
        // Sessions run out a few at a time, so the default-ish lease holds.
        .outbox({ leaseDurationMs: 5 * 60 * 1000, maxAttempts: 3 }),
    )
    .build();
}
