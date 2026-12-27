/**
 * From ClickHouse 26.3 a FINAL read opens every partition by default. The LangWatchQL reader may
 * change no setting, so its profile turns that off, added on its own once the model is written.
 * @see specs/lwql/access-model.feature
 */
import {
  FINAL_PRUNING_QUERY,
  FINAL_PRUNING_SETTING,
  opensEveryPartition,
} from "@langwatch/clickhouse-client";
import { createLogger, type Logger } from "@langwatch/observability";

import type { LangWatchQLProvisioningRepository } from "../../../repositories/langwatch-ql-provisioning.repository.ts";
import { clickHouseErrorSummary } from "../../../rules/langwatch-ql-config-store.rules.ts";
import { clickHouseLiteral } from "../../../rules/langwatch-ql-sql-literal.rules.ts";
import type { LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLSqlModeClusterGuardService } from "../../../services/langwatch-ql-sql-mode-cluster-guard.service.ts";

type Repository = Pick<LangWatchQLProvisioningRepository, "queryRows" | "runStatements">;

const topology = LangWatchQLSqlModeClusterGuardService.create();

export class LangWatchQLFinalReadProfileService {
  static create({
    logger = createLogger("langwatch:analytics:lwql:finalReadProfile"),
  }: { logger?: Logger } = {}): LangWatchQLFinalReadProfileService {
    return new LangWatchQLFinalReadProfileService(logger);
  }

  /** A server that refuses is named once; the check asks again every 5 minutes. */
  private warned = false;

  private constructor(private readonly logger: Logger) {}

  /**
   * Adds the setting where the server needs it and the profile lacks it. Never throws: without it
   * LangWatchQL answers the same and reads more. `ALTER` keeps the rest of the profile, and the
   * servers that know the setting (26.3 on) all know `ADD SETTINGS`.
   */
  async keep({
    repository,
    names,
  }: {
    repository: Repository;
    names: Pick<LangWatchQLNames, "settingsProfile">;
  }): Promise<void> {
    try {
      if (await this.holdsSetting({ repository, names })) return;
      if (!(await this.needsSetting({ repository }))) return;
      await repository.runStatements({
        failureLevel: "warn",
        statements: [
          `ALTER SETTINGS PROFILE ${names.settingsProfile} ADD SETTINGS ${FINAL_PRUNING_SETTING} = 0 CONST`,
        ],
      });
      this.logger.info("the LangWatchQL reader's FINAL reads now stay inside their time bound");
    } catch (error) {
      if (this.warned) return;
      this.warned = true;
      this.logger.warn(
        { error: clickHouseErrorSummary(error) },
        "lwql could not keep the reader's FINAL reads inside their time bound; they answer the same and read every partition",
      );
    }
  }

  private async holdsSetting({
    repository,
    names,
  }: {
    repository: Repository;
    names: Pick<LangWatchQLNames, "settingsProfile">;
  }): Promise<boolean> {
    const rows = await repository.queryRows(
      "SELECT setting_name FROM system.settings_profile_elements " +
        `WHERE profile_name = ${clickHouseLiteral(names.settingsProfile)} ` +
        `AND setting_name = ${clickHouseLiteral(FINAL_PRUNING_SETTING)}`,
    );
    return rows.length > 0;
  }

  /** On a cluster, only once every server knows it: an older one cannot load such a profile. */
  private async needsSetting({ repository }: { repository: Repository }): Promise<boolean> {
    const query = (sql: string) => repository.queryRows(sql);
    const { cluster, hosts } = await topology.widestOwnCluster(query);
    if (cluster === undefined) return opensEveryPartition(await query(FINAL_PRUNING_QUERY));
    const rows = await query(
      "SELECT toString(max(value)) AS value, toString(uniqExact(hostName())) AS hosts " +
        `FROM clusterAllReplicas(${clickHouseLiteral(cluster)}, system.settings) ` +
        `WHERE name = ${clickHouseLiteral(FINAL_PRUNING_SETTING)} AND readonly = 0`,
    );
    return opensEveryPartition(rows) && Number(rows[0]?.hosts) >= hosts;
  }
}
