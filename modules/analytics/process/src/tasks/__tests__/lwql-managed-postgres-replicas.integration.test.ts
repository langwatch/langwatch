/**
 * The PostgreSQL login of a managed ClickHouse of several replicas: what each replica answers when
 * the upgrade asks it for the login's role, over a real PostgreSQL.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lwqlPrivateLoginRole } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  createPlacementLogin,
  LOGIN_PASSWORD,
  provisioning,
  SCHEMA,
  type ScopeHarness,
  startScopeHarness,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import type { LangWatchQLProvisioningRepository } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import { LangWatchQLSqlModeClusterGuardService } from "../../services/langwatch-ql-sql-mode-cluster-guard.service.ts";

/**
 * Comma-joined admin URLs of the replicas in LWQL_TEST_CLICKHOUSE_REPLICA_URLS turn this on, as
 * the pushed key map's replica suite: replicas of one shard on this machine.
 */
const replicaUrls = (process.env.LWQL_TEST_CLICKHOUSE_REPLICA_URLS ?? "")
  .split(",")
  .map((url) => url.trim())
  .filter((url) => url !== "");

const PLACEMENT = "placement_pg_replicas";
const ROLE = lwqlPrivateLoginRole({ organizationId: PLACEMENT });
const DIRECT = "replica_login_direct";
const NESTED = "replica_login_nested";
const BETWEEN = "replica_login_between";

describe.runIf(replicaUrls.length > 1)("given a managed server of several replicas", () => {
  let scope: ScopeHarness;
  let repository: LangWatchQLProvisioningRepository & { close: () => Promise<void> };
  let cluster: string | undefined;

  /** What the replicas answer for one login, asked with its name as member or without. */
  const readLogin = ({ user, member }: { user: string; member?: string }) =>
    repository.readPostgresLogin({
      source: {
        credentials: {
          host: new URL(scope.postgres.container.getConnectionUri()).hostname,
          port: scope.postgres.container.getPort(),
          database: scope.postgres.container.getDatabase(),
          user,
          password: LOGIN_PASSWORD,
        },
      },
      role: ROLE,
      member,
      cluster,
    });

  beforeAll(async () => {
    scope = await startScopeHarness();
    await scope.applyAll(provisioning.postgresProjectKeysStatements({ schema: SCHEMA }));
    await createPlacementLogin({ harness: scope, login: DIRECT, placementId: PLACEMENT });
    await scope.applyAll([
      `CREATE ROLE ${BETWEEN} NOLOGIN`,
      `GRANT "${ROLE}" TO ${BETWEEN}`,
      `CREATE ROLE ${NESTED} LOGIN PASSWORD '${LOGIN_PASSWORD}'`,
      `GRANT lwql_scoped_reader, ${BETWEEN} TO ${NESTED}`,
    ]);
    repository = ClickHouseLangWatchQLProvisioningRepository.open({ url: replicaUrls[0] });
    ({ cluster } = await LangWatchQLSqlModeClusterGuardService.create().widestOwnCluster((sql) =>
      repository.queryRows(sql),
    ));
  }, 300_000);

  afterAll(async () => {
    await repository?.close();
    await scope?.stop();
  }, 60_000);

  describe("when the upgrade asks for the login's role", () => {
    const replicas = replicaUrls.length;

    /** @scenario "Every replica of a managed server is asked for the role of its PostgreSQL login" */
    it("counts a direct member on every replica, by its name and without it", async () => {
      const everyReplica = { kind: "read", replicas, members: replicas };

      expect(await readLogin({ user: DIRECT, member: DIRECT })).toEqual(everyReplica);
      expect(await readLogin({ user: DIRECT })).toEqual(everyReplica);
    });

    /** @scenario "Every replica of a managed server is asked for the role of its PostgreSQL login" */
    it("counts no replica for a login with the role through another role", async () => {
      const noReplica = { kind: "read", replicas, members: 0 };

      expect(await readLogin({ user: NESTED, member: NESTED })).toEqual(noReplica);
      expect(await readLogin({ user: NESTED })).toEqual(noReplica);
    });
  });
});
