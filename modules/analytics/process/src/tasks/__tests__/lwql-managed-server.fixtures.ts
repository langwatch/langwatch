/** One managed organisation's LangWatchQL set-up on a harness server, run and taken away again. */
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import type { LwqlPostgresCredentials } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import type { LwqlPrivateReader } from "../../rules/lwql-private-reader.rules.ts";
import { readPrivateRoute } from "../../rules/lwql-private-route.rules.ts";
import { LWQL_CONNECTION_DEFAULTS } from "../../services/langwatch-ql-connection.service.ts";
import { privatePlanOf } from "../lwql-private-targets.task.ts";
import { convergeLwqlPrivateRepository, type LwqlConvergencePlan } from "../lwql-provision.task.ts";

/** The shared run's plan in rendered mode, which a managed server cannot take. */
function sharedPlan(): LwqlConvergencePlan {
  const { restrictedUser, tenantSetting } = LWQL_CONNECTION_DEFAULTS;
  return {
    request: {
      requested: true,
      complete: true,
      connection: {
        url: "http://shared.invalid:8123",
        username: restrictedUser,
        password: "fake-shared-reader-password",
        database: "langwatch",
        tenantSetting,
      },
      postgresReaderPassword: "fake-shared-postgres-password",
      endpoint: { host: "shared.invalid", port: 5432, database: "langwatch" },
    },
    names: {
      database: "langwatch",
      restrictedUser,
      settingsProfile: "lwql_restricted",
      keyMapTable: "lwql_api_key_tenant_map",
      tenantSetting,
    },
    sourceDatabase: () => "langwatch",
    schema: "langwatch_lwql",
    settings: { LWQL_ACCESS_MODEL_MODE: "rendered" },
    openRepository: () => {
      throw new Error("the shared server is not converged by this suite");
    },
  };
}

/** The set-up for one organisation or placement whose route names the harness's fact database. */
export async function convergeManaged({
  harness,
  organizationId,
  reader,
  keyMapMode = "pushed",
  postgresLogin,
}: {
  harness: LangWatchQLClickHouseHarness;
  organizationId: string;
  reader: LwqlPrivateReader;
  keyMapMode?: LwqlKeyMapMode;
  /** The login its variable names; absent leaves the server with what it holds. */
  postgresLogin?: LwqlPostgresCredentials;
}): Promise<void> {
  const url = new URL(harness.connectionUrl);
  url.pathname = `/${harness.factDatabase}`;
  const read = readPrivateRoute({ url: url.toString() });
  if ("refusal" in read) throw new Error(`the private route is refused: ${read.refusal}`);
  const plan = privatePlanOf({
    shared: sharedPlan(),
    endpoint: { organizationId, url: url.toString(), serverKind: "managed" },
    address: read.route,
    reader,
    keyMapMode,
    postgresLogin,
  });
  const repository = plan.openRepository();
  try {
    await convergeLwqlPrivateRepository({ repository, plan });
  } finally {
    await repository.close();
  }
}

/** Drops the reader with its row policies and its profile, whichever run left them. */
export async function dropManagedReader({
  harness,
  reader,
}: {
  harness: LangWatchQLClickHouseHarness;
  reader: LwqlPrivateReader;
}): Promise<void> {
  const policies = await selectRows<{ name: string; object: string }>(
    harness.admin,
    `SELECT short_name AS name, concat(database, '.', table) AS object FROM system.row_policies ` +
      `WHERE has(apply_to_list, '${reader.username}')`,
  );
  await harness.applyAsAdmin([
    ...policies.map(({ name, object }) => `DROP ROW POLICY IF EXISTS ${name} ON ${object}`),
    `DROP USER IF EXISTS ${reader.username}`,
    `DROP SETTINGS PROFILE IF EXISTS ${reader.settingsProfile}`,
  ]);
}
