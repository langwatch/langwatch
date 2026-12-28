/**
 * From ClickHouse 26.3 a FINAL read opens every partition by default. The LangWatchQL reader may
 * change no setting, so its profile turns that off, added on its own once the model is written.
 * @see specs/lwql/access-model.feature
 */
import { createLogger, type Logger } from "@langwatch/observability";

import type { LangWatchQLProvisioningRepository } from "../../../repositories/langwatch-ql-provisioning.repository.ts";
import { clickHouseErrorSummary } from "../../../rules/langwatch-ql-config-store.rules.ts";
import type { LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLSqlModeClusterGuardService } from "../../../services/langwatch-ql-sql-mode-cluster-guard.service.ts";

type Repository = Pick<
  LangWatchQLProvisioningRepository,
  "queryRows" | "holdsFinalPruning" | "opensEveryPartition" | "addFinalPruning"
>;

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
   * LangWatchQL answers the same and reads more.
   */
  async keep({
    repository,
    names,
  }: {
    repository: Repository;
    names: Pick<LangWatchQLNames, "settingsProfile">;
  }): Promise<void> {
    const profile = names.settingsProfile;
    try {
      if (await repository.holdsFinalPruning({ profile })) return;
      const query = (sql: string) => repository.queryRows(sql);
      const widest = await topology.widestOwnCluster(query);
      // system.replicas can see replicas system.clusters does not: one of them may be older.
      const replicaCount = await topology.maxReplicaHostCount(query);
      const listedHosts = widest.cluster === undefined ? 1 : widest.hosts;
      if (replicaCount > listedHosts) return;
      if (!(await repository.opensEveryPartition(widest))) return;
      await repository.addFinalPruning({ profile });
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
}
