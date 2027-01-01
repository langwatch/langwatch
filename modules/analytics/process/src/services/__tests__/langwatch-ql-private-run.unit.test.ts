/**
 * A run on a postgres-mode organisation's own server, through the real gate, probe, router and
 * service: an organisation with no live project is answered as today, and a server that does
 * not answer refuses the run unavailable, writing nothing (ADR-200).
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import type { TenantRoute } from "@langwatch/clickhouse-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createLangWatchQLService,
  EVERY_CATALOGUE_PERMISSION,
} from "../../app/__tests__/analytics.fixture.ts";
import { RoutedLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import {
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { MemoryLangWatchQLAccessModelAnswerRepository } from "../../repositories/memory/memory.langwatch-ql-access-model-answer.repository.ts";
import { MemoryLwqlKeyMapConflictRepository } from "../../repositories/memory/memory.langwatch-ql-key-map-conflict.repository.ts";
import {
  MEMORY_SHARED_ORIGIN,
  MemoryLangWatchQLPlacementRepository,
} from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { LangWatchQLPlacementGateService } from "../langwatch-ql-placement-gate.service.ts";
import {
  LangWatchQLPrivateAccessModelProbeService,
  type PrivateProbeDeps,
} from "../langwatch-ql-private-access-model-probe.service.ts";

const ROUTED = { id: "project-routed", lwqlKey: "lwql-routed" };
const POSTGRES = { kind: "mode", mode: "postgres" } as const;

/** The organisation's own server: answers every statement with no row, or does not answer. */
class OwnServer extends LangWatchQLExecutorRepository {
  readonly requests: LangWatchQLExecutionRequest[] = [];

  constructor(private readonly answers: boolean) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.requests.push(request);
    if (!this.answers) return Promise.reject(new Error("connect ECONNREFUSED 10.0.0.9:8443"));
    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: [],
      statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
    });
  }
}

function runOver({ answers, liveKeys }: { answers: boolean; liveKeys: boolean }) {
  const server = new OwnServer(answers);
  const answerCache = MemoryLangWatchQLAccessModelAnswerRepository.create();
  const router = RoutedLangWatchQLExecutorRepository.create({
    privateReader: ({ organizationId }) => privateReaderOf({ keyPepper: "pepper", organizationId }),
    connection: {
      url: MEMORY_SHARED_ORIGIN,
      username: "langwatch_lwql",
      password: "lwql-password",
      database: "analytics",
      tenantSetting: "custom_lwql_key_hash",
    },
    route: () =>
      Promise.resolve<TenantRoute>({
        kind: "private",
        organizationId: ROUTED.id,
        url: "https://route-user:route-password@routed.invalid:8443/acme_db",
      }),
    createExecutor: () => server,
    keyMapModeOf: () => POSTGRES,
  });
  const service = createLangWatchQLService({
    executor: router,
    database: "analytics",
    placement: LangWatchQLPlacementGateService.create({
      placement: MemoryLangWatchQLPlacementRepository.create({ routedTenants: [ROUTED.id] }),
      target: { configured: true, origin: MEMORY_SHARED_ORIGIN },
      accessModel: { configured: true, probeOwner: () => Promise.resolve("sql_store") },
      privateAccessModel: LangWatchQLPrivateAccessModelProbeService.create({
        router,
        keyMapModeOf: () => POSTGRES,
        projects: createApiFixture<PrivateProbeDeps["projects"]>({
          findLwqlKeysByOrganization: async () => (liveKeys ? [ROUTED] : []),
          findOrganizationIds: async ({ projectIds }) =>
            projectIds.map((id) => ({ id, organizationId: ROUTED.id })),
        }),
      }),
      answers: answerCache,
      conflicts: MemoryLwqlKeyMapConflictRepository.create(),
      keyMapModeOf: () => POSTGRES,
    }),
  });
  const run = () =>
    service.execute({
      project: ROUTED,
      protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
      sql: "SELECT count() AS n FROM trace_metrics LIMIT 1",
    });
  return { run, server, answerCache };
}

describe("given a postgres-mode private organisation with zero live projects", () => {
  describe("when the gate probes it and a run executes", () => {
    /** @scenario "A postgres-mode organisation with no live project is answered as today" */
    it("then the run reads zero rows with no refusal, and no key row was read", async () => {
      const { run, server } = runOver({ answers: true, liveKeys: false });

      const result = await run();

      expect(result.rows).toEqual([]);
      expect(server.requests.some((request) => request.sql.includes("lwql_project_keys"))).toBe(
        false,
      );
    });
  });
});

describe("given the route's server does not answer", () => {
  describe("when a run executes", () => {
    /** @scenario "A run while the link is down is refused unavailable" */
    it("then it is refused lwql_unavailable, only a read was attempted and no answer was kept", async () => {
      const { run, server, answerCache } = runOver({ answers: false, liveKeys: true });

      await expect(run()).rejects.toMatchObject({ code: "lwql_unavailable" });

      expect(server.requests.length).toBeGreaterThan(0);
      for (const request of server.requests) expect(request.sql).toMatch(/^SELECT /);
      expect(server.requests.some((request) => request.sql.includes("trace_metrics"))).toBe(false);
      await expect(
        answerCache.findAnswer({
          origin: `private:http://${ROUTED.id}.memory.invalid:8123:${ROUTED.id}:postgres`,
        }),
      ).resolves.toBeNull();
    });
  });
});
