import "@langwatch/time/polyfill";
import process from "node:process";

import { bootNodeExecutable, configureLogger, createLogger } from "@langwatch/observability";
import { processLoggerConfiguration } from "@langwatch/process/observability-owner";
import { setProcessGlobals } from "@langwatch/process/process-globals";
import { RedisConnectionService, RedisShutdownService } from "@langwatch/redis-client";
import { secretLogRedactPaths, SecretsChain, SecretsResolver } from "@langwatch/secrets";

import type { CopyDirection } from "./clickhouse-copy-organization.arguments.ts";
import {
  processEnvironment,
  resolveTasksConfig,
  resolveTasksEnvironment,
  tasksSecrets,
  type TaskConnections,
  type TaskInput,
  type TasksConfig,
} from "./config.ts";
import { openTasksDatabase } from "./database.ts";
import type { DeclaredCodeSteps } from "./upgrade.ts";

type TaskRun = (input: TaskInput) => Promise<void>;

// Each task loads its own graph when it runs, so a seed never pays for the migration pass.
const tasks = new Map<string, () => Promise<TaskRun>>([
  ["lwql-provision", async () => (await import("./lwql-provision.ts")).lwqlProvision],
  [
    "lwql-render-access-config",
    async () => (await import("./lwql-render-access-config.ts")).lwqlRenderAccessConfig,
  ],
  [
    "system-migrations-pass",
    async () => (await import("./system-migrations-pass.ts")).systemMigrationsPass,
  ],
  ["storage-seed", async () => (await import("./storage-seed/storage-seed.ts")).storageSeed],
  [
    "dashboards-demo-seed",
    async () => (await import("./storage-seed/seed-dashboards-demo.ts")).seedDashboardsDemo,
  ],
  ["upgrade-ledger-seed", async () => (await import("./upgrade-ledger-seed.ts")).upgradeLedgerSeed],
  ["upgrade", async () => (await import("./upgrade.ts")).upgrade],
]);

/**
 * The module tree loads only for `upgrade status|plan`; the run and lwql-provision
 * never boot it.
 */
const installedCodeSteps: DeclaredCodeSteps = async (use) =>
  (await import("./module-task.ts")).installedCodeSteps(use);

/** Tasks that take no upgrade lease here: their own leases, or no database at all. */
const LOCK_FREE_TASKS = new Set([
  "system-migrations-pass",
  "lwql-render-access-config",
  "upgrade",
  // Minutes of HTTP to a running stack; its upserts need no lease against itself.
  "dashboards-demo-seed",
]);

/** Built in here with flags of their own, so they are neither in `tasks` nor module tasks. */
const COPY_ORGANIZATION_TASKS = new Map<string, CopyDirection>([
  ["clickhouse-copy-organization", "out"],
  ["clickhouse-copy-organization-back", "back"],
]);

type FlaggedTaskRun = (input: { input: TaskInput; args: readonly string[] }) => Promise<void>;

/**
 * Moves between ClickHouse servers, with flags of their own too. A move takes the upgrade lease
 * itself unless it only plans; a list is one statement in Postgres and takes none.
 */
const MOVE_TASKS = new Map<string, () => Promise<FlaggedTaskRun>>([
  [
    "clickhouse-move-organization",
    async () => (await import("./clickhouse-move-organization.ts")).clickhouseMoveOrganization,
  ],
  [
    "clickhouse-move-group",
    async () => (await import("./clickhouse-move-group.ts")).clickhouseMoveGroup,
  ],
  [
    "clickhouse-placement-list",
    async () => (await import("./clickhouse-placement-list.ts")).clickhousePlacementList,
  ],
]);

/** A name this executable does not run itself goes to the module tasks. */
export function isModuleTaskName(name: string): boolean {
  return !tasks.has(name) && !COPY_ORGANIZATION_TASKS.has(name) && !MOVE_TASKS.has(name);
}

/** Unknown names, or `upgrade` beside a leased task, which would wait on its own lease. */
function refuseUnrunnable(argv: readonly string[]): void {
  if (argv.length === 0 || argv.some((name) => !tasks.has(name))) {
    const available = [
      ...tasks.keys(),
      ...COPY_ORGANIZATION_TASKS.keys(),
      ...MOVE_TASKS.keys(),
    ].join(", ");
    throw new Error(`Pass task names in order. Available tasks: ${available}`);
  }
  const leased = argv.some((name) => !LOCK_FREE_TASKS.has(name));
  if (leased && argv.includes("upgrade")) {
    throw new Error("Run `upgrade` on its own: it takes the upgrade lease the other tasks hold");
  }
}

export async function runTasks(argv: readonly string[], input: TaskInput): Promise<void> {
  // Takes its own flags and no upgrade lease: a copy runs for hours and never holds up a deploy.
  const direction = COPY_ORGANIZATION_TASKS.get(argv[0] ?? "");
  if (direction !== undefined) {
    const { clickhouseCopyOrganization } = await import("./clickhouse-copy-organization.ts");
    await clickhouseCopyOrganization({ input, args: argv.slice(1), direction });
    return;
  }
  const loadMove = MOVE_TASKS.get(argv[0] ?? "");
  if (loadMove !== undefined) {
    await (
      await loadMove()
    )({ input, args: argv.slice(1) });
    return;
  }
  if (argv[0] === "upgrade" && argv.length > 1) {
    const { runUpgradeCommand } = await import("./upgrade.ts");
    const exitCode = await runUpgradeCommand({
      args: argv.slice(1),
      input,
      codeSteps: installedCodeSteps,
    });
    if (exitCode !== 0) process.exitCode = exitCode;
    return;
  }
  refuseUnrunnable(argv);

  const run = async () => {
    const logger = createLogger("langwatch:tasks");
    for (const name of argv) {
      input.signal.throwIfAborted();
      const load = tasks.get(name);
      if (!load) throw new Error(`Unknown task: ${name}`);
      const task = await load();
      logger.info({ task: name }, "task starting");
      await task(input);
      input.signal.throwIfAborted();
      logger.info({ task: name }, "task finished");
    }
  };

  const database = input.connections.database;
  if (database && argv.some((name) => !LOCK_FREE_TASKS.has(name))) {
    await database.hold(run);
  } else {
    await run();
  }
}

/**
 * The runner's one secrets seam: each connection string lives only inside the
 * closure `into` hands it to, and what escapes is the connector built there.
 */
async function openConnections({
  config,
  chain,
}: {
  config: TasksConfig;
  chain: SecretsChain;
}): Promise<TaskConnections> {
  const resolver = SecretsResolver.over(chain);
  const declared = Object.values(tasksSecrets);
  await resolver.preflight(declared);
  const secrets = resolver.scopeTo("tasks", declared);

  // Each URL is spent where it is read: the connection is what comes back.
  const database = await secrets.into(tasksSecrets.databaseUrl, (url) =>
    url === undefined ? null : openTasksDatabase(url, config),
  );
  const redis = await secrets.into(tasksSecrets.redisUrl, (url) =>
    secrets.into(tasksSecrets.redisClusterEndpoints, (clusterEndpoints) =>
      url === undefined && clusterEndpoints === undefined
        ? null
        : new RedisConnectionService().connect({ url, clusterEndpoints }),
    ),
  );

  resolver.seal();

  return { database, redis };
}

async function main(): Promise<void> {
  const { configuration, deprecations } = processLoggerConfiguration({
    environment: processEnvironment,
    serviceName: "langwatch-tasks",
  });
  configureLogger({
    ...configuration,
    redactPaths: secretLogRedactPaths(Object.values(tasksSecrets)),
  });
  for (const deprecation of deprecations) createLogger("langwatch:tasks").warn(deprecation);
  // Main stamped the system migrations too; every task here mints ids with the same prefix.
  setProcessGlobals({ environment: processEnvironment });
  const argv = process.argv.slice(2);
  const [first, ...rest] = argv;
  if (first === "upgrade" && rest[0] === "steps") {
    // The image's code step list, over memory stores: no connection, no secret, no lock.
    const { upgradeSteps } = await import("./upgrade-steps.ts");
    await upgradeSteps({ args: rest.slice(1) });
    return;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  if (first !== undefined && isModuleTaskName(first)) {
    try {
      // Only module tasks load every module; the migrations stay a small graph.
      const { runModuleTask } = await import("./module-task.ts");
      await runModuleTask({
        name: first,
        args: rest,
        signal: controller.signal,
        plugins: {
          taskModules: resolveTasksConfig({ ...processEnvironment }).taskModules,
          importModule: (specifier) => import(specifier),
        },
      });
    } finally {
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    }
    return;
  }
  const source = { ...processEnvironment };
  const environment = resolveTasksEnvironment(source);
  const config = resolveTasksConfig(source);
  const chain = SecretsChain.start({ environment: processEnvironment })
    .withEnv()
    .withFile()
    .withOnePassword(config.onePasswordAccount);
  const connections = await openConnections({ config, chain });
  try {
    await runTasks(argv, {
      config,
      connections,
      chain,
      environment,
      signal: controller.signal,
    });
  } finally {
    // Whoever opened a connection closes it; a task only uses one.
    if (connections.redis) await RedisShutdownService.create().shutdown(connections.redis);
    await connections.database?.close();
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}

if (import.meta.main) await bootNodeExecutable("langwatch-tasks", main);
