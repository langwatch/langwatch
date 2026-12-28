/** A LangWatch process over a managed placement, and a project made while it runs. */
import {
  PROJECT_A,
  SCHEMA,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LwqlLocalKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-local-key-map.repository.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { RoutedLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import type { LwqlPrivateReader } from "../../rules/lwql-private-reader.rules.ts";
import { LwqlLocalKeyMapService } from "../../services/langwatch-ql-local-key-map.service.ts";
import type { ManagedPlacement } from "./lwql-managed-placement.fixtures.ts";

/** The router of one process: its own executors and its own memory of what it copied. */
export function routerOfOneProcess({
  placement,
  placementId,
  reader,
  keyMapMode,
}: {
  placement: ManagedPlacement;
  placementId: string;
  reader: LwqlPrivateReader;
  keyMapMode: LwqlKeyMapMode;
}): RoutedLangWatchQLExecutorRepository {
  const url = new URL(placement.clickHouse.connectionUrl);
  url.pathname = `/${placement.database}`;
  return RoutedLangWatchQLExecutorRepository.create({
    connection: {
      url: "http://shared.invalid:8123",
      username: "shared",
      password: "shared",
      database: "langwatch",
      tenantSetting: "custom_api_key_hash",
    },
    route: () =>
      Promise.resolve({ kind: "private", organizationId: placementId, url: url.toString() }),
    createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    privateReader: () => reader,
    keyMapModeOf: () => ({ kind: "mode", mode: keyMapMode }),
    serverKindOf: () => "managed",
    localKeyMap: LwqlLocalKeyMapService.create({
      openRepository: ({ url: server }) => {
        const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
          url: server,
        });
        return { repository: LwqlLocalKeyMapClickHouseRepository.create({ statements }), close };
      },
    }),
  });
}

/** A project of the first organization with its traces, made after the upgrade ran. */
export async function addProject({
  placement: { clickHouse, scope, database },
  id,
}: {
  placement: ManagedPlacement;
  id: string;
}): Promise<void> {
  const own = JSON.stringify({ id, slug: id, apiKey: `api-${id}`, lwqlKey: `lwql-key-${id}` });
  await scope.applyAll([
    `INSERT INTO ${SCHEMA}."Project" SELECT (jsonb_populate_record(p, '${own}'::jsonb)).* ` +
      `FROM ${SCHEMA}."Project" p WHERE id = '${PROJECT_A}'`,
  ]);
  await clickHouse.applyAsAdmin([
    `INSERT INTO ${database}.trace_summaries SELECT * REPLACE ('${id}' AS TenantId) ` +
      `FROM ${database}.trace_summaries AS source WHERE source.TenantId = '${PROJECT_A}'`,
  ]);
}
