import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { createLogger } from "@langwatch/observability";
import {
  type BootedApplication,
  type IdIndexRetention,
  loadTaskModules,
  parseTaskModuleSpecifiers,
  processConfig,
  Server,
} from "@langwatch/process";
import { Task, TaskCatalogue } from "@langwatch/task";
import { upcastStepsOf } from "@langwatch/upgrade/runner";
import { isDeclaredMigrationStep } from "@langwatch/upgrade/step";

import { processEnvironment } from "./config.ts";
import { processModules } from "./process-modules.generated.ts";
import type { DeclaredCodeSteps } from "./upgrade.ts";

/** Each module's id-index fill raises its indexes' retention through data-retention. */
const raiseThroughDataRetention: IdIndexRetention =
  ({ api }) =>
  (input) =>
    api(DataRetentionApi).raiseIdIndexRetention(input);

const isTask = (contribution: unknown): contribution is Task => contribution instanceof Task;

/** Which plugin task modules to load, and the entry point's own `import()` to load them with. */
export interface TaskModulePlugins {
  /** The raw `LANGWATCH_TASK_MODULES` value; unset or blank loads nothing. */
  readonly taskModules: string | undefined;
  /** An env-named specifier cannot be a static import; only the entry may import it. */
  readonly importModule: (specifier: string) => Promise<unknown>;
}

/** Unreachable: with no plugins named, no specifier is ever imported. */
const refuseImport = (specifier: string): Promise<unknown> =>
  Promise.reject(new Error(`No task module loader was given for "${specifier}"`));

/** Boots the modules in the tasks role, hands the running App to `use`, and closes it after. */
export async function withTasksApp<Result>({
  use,
}: {
  use: (app: BootedApplication) => Promise<Result>;
}): Promise<Result> {
  const server = await Server.create("langwatch-tasks")
    .withEnvironment(processEnvironment)
    .withConfig(processConfig(processModules))
    // Ephemeral health door: API_PORT is the api's. specs/tasks/task-launcher.feature
    .withHealthPort(0)
    .withSecrets((config, secrets) =>
      secrets.withEnv().withFile().withOnePassword(config.process.onePasswordAccount),
    )
    .withProcessOwnership(false)
    .withIdIndexRetention(raiseThroughDataRetention)
    .start();
  try {
    const app = await server.container("tasks").boot();
    await server.run(app);
    return await use(app);
  } finally {
    await server.close();
  }
}

/** The tasks process's `.withMigrations` steps (round 14) and event upcasts (Alex, 2026-10-09). */
export const installedCodeSteps: DeclaredCodeSteps = (use) =>
  withTasksApp({
    use: (app) =>
      use({ steps: app.migrationSteps(isDeclaredMigrationStep), upcasts: upcastStepsOf({ app }) }),
  });

/**
 * Boots the modules in the tasks role and runs one declared task: main's `<name> <args…>`.
 * `LANGWATCH_TASK_MODULES` adds plugin tasks; a `createTasks(app)` gets the booted App (Alex,
 * 2026-10-05). Spec: specs/tasks/task-modules-loader.feature.
 */
export async function runModuleTask({
  name,
  args,
  signal,
  plugins,
}: {
  name: string;
  args: readonly string[];
  signal: AbortSignal;
  /** Absent loads no plugin module, as a run that names only an installed module's task. */
  plugins?: TaskModulePlugins;
}): Promise<void> {
  await withTasksApp({
    use: async (app) => {
      const loaded = await loadTaskModules({
        specifiers: parseTaskModuleSpecifiers(plugins?.taskModules),
        host: app,
        isTask,
        importModule: plugins?.importModule ?? refuseImport,
      });
      const catalogue = TaskCatalogue.create({ tasks: [...app.tasks(isTask), ...loaded] });
      const logger = createLogger("langwatch:tasks");
      signal.throwIfAborted();
      const startedAt = performance.now();
      logger.info({ task: name }, "task starting");
      await catalogue.get({ name }).run({ args, signal });
      const elapsedMs = Math.round(performance.now() - startedAt);
      logger.info({ task: name, elapsedMs }, "task finished");
    },
  });
}
