import {
  type LwqlProvisioningDatabase,
  LwqlProvisionTask,
  LwqlStagedServer,
} from "@langwatch/analytics-process";
import { createLogger } from "@langwatch/observability";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type { TaskInput } from "./config.ts";

export type { LwqlProvisioningDatabase };

export async function lwqlProvision({
  config,
  connections,
  chain,
  environment,
  signal,
  failOnError = false,
}: TaskInput & { failOnError?: boolean }): Promise<void> {
  if (config.skipLwqlProvision) {
    createLogger("langwatch:tasks:lwql-provision").info(
      "SKIP_LWQL_PROVISION=true — skipping LangWatchQL provisioning",
    );
    return;
  }

  const database = connections.database;
  if (!database) throw new Error("This task needs DATABASE_URL");

  await LwqlProvisionTask.create({
    database: () => database.client,
    source: environment,
    lookup: (id) => chain.fetch(id),
    lookupFamily: (prefix) => chain.fetchFamily(prefix),
    failOnError,
  }).run({
    args: [],
    signal,
  });
}

/** What a move asks of LangWatchQL on the server it goes to. */
export type StagedLwql = Pick<LwqlStagedServer, "provision" | "fillProjectKeys">;

/**
 * LangWatchQL of the staged server an organization is about to move to. Undefined where the
 * deployment turns its provisioning off; throws where this process lacks the app's settings.
 */
export async function openStagedLwql({
  config,
  chain,
  environment,
  client,
  organizationId,
}: {
  config?: Pick<TaskInput["config"], "skipLwqlProvision">;
  chain?: Pick<TaskInput["chain"], "fetch" | "fetchFamily">;
  environment: TaskInput["environment"];
  client: (LwqlProvisioningDatabase & Pick<PrismaClient, "project">) | undefined;
  organizationId: string;
}): Promise<StagedLwql | undefined> {
  if (config?.skipLwqlProvision) return undefined;
  if (!client) throw new Error("This task needs DATABASE_URL to provision LangWatchQL");
  return LwqlStagedServer.open({
    organizationId,
    database: client,
    findProjects: () =>
      client.project.findMany({
        where: { team: { organizationId }, archivedAt: null },
        select: { id: true, lwqlKey: true },
      }),
    source: { ...environment },
    ...(chain === undefined
      ? {}
      : {
          lookup: (id: string) => chain.fetch(id),
          lookupFamily: (prefix: string) => chain.fetchFamily(prefix),
        }),
  });
}
