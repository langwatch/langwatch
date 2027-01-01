import readline from "node:readline";
import { isDeepStrictEqual } from "node:util";
import * as path from "path";

import chalk from "chalk";
import * as yaml from "js-yaml";
import type { Ora } from "ora";

import { PromptConverter } from "@/cli/utils/promptConverter";
import {
  type CliOutput,
  normalizeResponseFormat,
  outputsToResponseFormat,
} from "@/cli/utils/responseFormat";
import { formatApiErrorMessage } from "@/client-sdk/services/_shared/format-api-error";
import {
  type ConfigData,
  PromptsApiService,
  PromptsError,
  type SyncAction,
} from "@/client-sdk/services/prompts";
import type { PromptResponse } from "@/client-sdk/services/prompts/types";

import type { PromptsConfig, PromptsLock, RuntimeParameters, SyncResult } from "../types";
import { localPromptConfigSchema } from "../types-prompt";
import { resolveCredentials } from "../utils/apiKey";
import { FileManager } from "../utils/fileManager";
import { ensureProjectInitialized } from "../utils/init";
import { printModelWarnings } from "../utils/modelWarnings";
import { fieldsLocalFileCannotHold } from "../utils/promptFileFidelity";
import { createSpinner } from "../utils/spinner";

// Handle conflict resolution - show diff and ask user to choose
const handleConflict = async (
  promptName: string,
  conflictInfo: {
    localVersion: number;
    remoteVersion: number;
    differences: string[];
    remoteConfigData: unknown;
  },

  forceResolution?: "local" | "remote",
): Promise<"local" | "remote" | "abort"> => {
  console.log(chalk.yellow(`\n⚠ Conflict detected for prompt: ${chalk.cyan(promptName)}`));
  console.log(
    chalk.gray(
      `Local version: ${conflictInfo.localVersion}, Remote version: ${conflictInfo.remoteVersion}`,
    ),
  );

  if (conflictInfo.differences.length > 0) {
    console.log(chalk.yellow("\nDifferences:"));
    conflictInfo.differences.forEach((diff) => {
      console.log(chalk.gray(`  • ${diff}`));
    });
  }

  // Auto-resolve if --force-local or --force-remote was passed
  if (forceResolution) {
    console.log(
      chalk.yellow(
        `\nAuto-resolving conflict: using ${forceResolution} version (--force-${forceResolution})`,
      ),
    );
    return forceResolution;
  }

  console.log(chalk.yellow("\nOptions:"));
  console.log("  [l] Use local version (overwrite remote)");
  console.log("  [r] Use remote version (overwrite local)");
  console.log("  [a] Abort push for this prompt");

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question("Choose resolution (l/r/a): ", (answer: string) => {
      rl.close();
      const choice = answer.toLowerCase();
      if (choice === "l" || choice === "local") {
        resolve("local");
      } else if (choice === "r" || choice === "remote") {
        resolve("remote");
      } else {
        resolve("abort");
      }
    });
  });
};

type LocalPromptConfig = ReturnType<typeof FileManager.loadLocalPrompt>;
type LocalPromptContent = Pick<LocalPromptConfig, "model" | "modelParameters" | "messages"> & {
  response_format?: unknown;
};
type PromptSyncResult = Awaited<ReturnType<PromptsApiService["sync"]>>;
type ConflictResolution = "local" | "remote" | "abort" | null;

const configDataFrom = (localConfig: LocalPromptContent): ConfigData => {
  const configData: ConfigData = {
    model: localConfig.model,
    prompt: PromptConverter.extractSystemPrompt(localConfig.messages),
    messages: PromptConverter.filterNonSystemMessages(localConfig.messages) as {
      role: "system" | "user" | "assistant";
      content: string;
    }[],
    temperature: localConfig.modelParameters?.temperature,
    max_tokens: localConfig.modelParameters?.max_tokens,
    inputs: [{ identifier: "input", type: "str" }],
    outputs: PromptConverter.outputsFromLocal(localConfig.response_format),
    // response_format is derived from outputs on the server side
  };

  return configData;
};

/** What the server holds for a prompt, however its answer spelled it. */
type RemotePrompt = { configData: ConfigData; parameters?: RuntimeParameters };

const remotePromptFromConflict = (
  conflictInfo: NonNullable<PromptSyncResult["conflictInfo"]>,
): RemotePrompt => ({
  configData: conflictInfo.remoteConfigData,
  parameters: conflictInfo.remoteParameters,
});

const remotePromptFromResponse = (prompt: PromptResponse): RemotePrompt => ({
  configData: {
    model: prompt.model,
    prompt: prompt.prompt,
    messages: PromptConverter.filterNonSystemMessages(prompt.messages),
    inputs: prompt.inputs,
    outputs: prompt.outputs,
    temperature: prompt.temperature,
    max_tokens: prompt.maxTokens,
  },
  parameters: prompt.parameters,
});

/** The server's prompt as a local file spells it. */
const localFileFrom = ({ promptName, remote }: { promptName: string; remote: RemotePrompt }) => {
  const { configData, parameters = {} } = remote;
  const responseFormat = outputsToResponseFormat(
    configData.outputs as CliOutput[] | undefined,
    promptName,
  );
  return {
    model: configData.model,
    modelParameters: {
      temperature: configData.temperature,
      max_tokens: configData.max_tokens,
    },
    messages: [
      // A local file refuses a message without text, so an empty system prompt is left out.
      ...(configData.prompt ? [{ role: "system" as const, content: configData.prompt }] : []),
      ...(configData.messages ?? []),
    ],
    ...(responseFormat ? { response_format: responseFormat } : {}),
    // Only write `parameters` when present, matching
    // PromptConverter.fromMaterializedToYaml: avoids writing an
    // empty `parameters: {}` into prompt files that have none.
    ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
  };
};

const writeRemotePrompt = ({
  promptName,
  filePath,
  remote,
}: {
  promptName: string;
  filePath: string;
  remote: RemotePrompt;
}): void => {
  const remotePrompt = localFileFrom({ promptName, remote });
  // The platform allows a message without text, which would leave a file the CLI cannot load.
  const parsed = localPromptConfigSchema.safeParse(remotePrompt);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => issue.message).join(", ");
    throw new Error(
      `The platform's version does not fit a local file, so it was not pulled: ${problems}`,
    );
  }

  const yamlContent = yaml.dump(remotePrompt, {
    lineWidth: -1,
    noRefs: true,
    sortKeys: false,
  });

  FileManager.replacePromptFile({ filePath, text: yamlContent });
};

/**
 * The outputs to save for the local file. A simple schema reads the same whether the platform holds
 * it as a JSON Schema output or as text fields, so an unedited one keeps the platform's outputs.
 */
const outputsForLocalVersion = ({
  promptName,
  localConfig,
  remoteOutputs,
}: {
  promptName: string;
  localConfig: LocalPromptConfig;
  remoteOutputs: ConfigData["outputs"] | undefined;
}): ReturnType<typeof PromptConverter.outputsFromLocal> => {
  const isUnedited =
    remoteOutputs !== undefined &&
    isDeepStrictEqual(
      outputsToResponseFormat(remoteOutputs as CliOutput[], promptName),
      normalizeResponseFormat(localConfig.response_format),
    );
  return isUnedited ? remoteOutputs : PromptConverter.outputsFromLocal(localConfig.response_format);
};

const fieldsNotKept = ({
  promptName,
  remote,
}: {
  promptName: string;
  remote: RemotePrompt;
}): string[] =>
  fieldsLocalFileCannotHold({
    sent: configDataFrom(localFileFrom({ promptName, remote })),
    remote: remote.configData,
  });

const warnNotKept = ({
  promptName,
  version,
  fields,
  isTaken,
}: {
  promptName: string;
  version: number;
  fields: string[];
  isTaken: boolean;
}): void => {
  const consequence = isTaken
    ? "They are not in the file, so the next push drops them on the platform."
    : "The file and its version in prompts-lock.json stay as they are. To take the version without them, run: langwatch prompt push --force-remote";
  console.log(
    chalk.yellow(
      `\n⚠ Version ${version} of ${chalk.cyan(promptName)} has parts a local file cannot hold: ${fields.join(", ")}`,
    ),
  );
  console.log(chalk.gray(`  ${consequence}`));
};

/** Writes the lock entry, and answers what the update that resolves a conflict said. */
const recordLockEntry = async ({
  promptName,
  filePath,
  localConfig,
  syncResult,
  conflictResolution,
  lock,
  promptsApiService,
}: {
  promptName: string;
  filePath: string;
  localConfig: LocalPromptConfig;
  syncResult: PromptSyncResult;
  conflictResolution: ConflictResolution;
  lock: PromptsLock;
  promptsApiService: PromptsApiService;
}): Promise<{ warnings?: { message: string }[] }> => {
  if (syncResult.prompt) {
    lock.prompts[promptName] = {
      version: syncResult.prompt.version,
      versionId: syncResult.prompt.versionId,
      materialized: filePath,
    };
  } else if (syncResult.action === "conflict") {
    const remoteVersion = syncResult.conflictInfo?.remoteVersion ?? 0;
    if (conflictResolution === "remote") {
      lock.prompts[promptName] = {
        version: remoteVersion,
        versionId: "remote_version",
        materialized: filePath,
      };
    } else {
      const formattedConfig = PromptConverter.fromLocalToApiFormat(localConfig);
      const updatedPrompt = await promptsApiService.update(promptName, {
        ...formattedConfig,
        outputs: outputsForLocalVersion({
          promptName,
          localConfig,
          remoteOutputs: syncResult.conflictInfo?.remoteConfigData.outputs,
        }),
        commitMessage: `Updated via CLI: synced from local file`,
      });
      const fields = fieldsLocalFileCannotHold({
        sent: configDataFrom(localConfig),
        remote: { inputs: updatedPrompt.inputs, outputs: updatedPrompt.outputs },
      });
      if (fields.length > 0) {
        warnNotKept({ promptName, version: updatedPrompt.version, fields, isTaken: true });
      }
      lock.prompts[promptName] = {
        version: updatedPrompt.version,
        versionId: updatedPrompt.versionId,
        materialized: filePath,
      };
      return updatedPrompt;
    }
  }
  return {};
};

/** Prints what the save of one prompt warned about, with the prompt's name. */
const printPromptWarnings = ({
  promptName,
  answer: { warnings = [] },
  pushSpinner,
}: {
  promptName: string;
  answer: { warnings?: { message: string }[] };
  pushSpinner: Ora;
}): void => {
  if (warnings.length === 0) return;
  pushSpinner.stop();
  printModelWarnings({
    warnings: warnings.map(({ message }) => ({ message: `${promptName}: ${message}` })),
  });
  pushSpinner.start();
};

/** Records what the sync did in the result, and names it for the spinner. */
const recordAction = ({
  promptName,
  syncResult,
  conflictResolution,
  newerPrompt,
  result,
}: {
  promptName: string;
  syncResult: PromptSyncResult;
  conflictResolution: ConflictResolution;
  newerPrompt?: PromptResponse;
  result: SyncResult;
}): string => {
  let actionText: string;
  if (newerPrompt) {
    actionText = "Pulled";
    result.fetched.push({
      name: promptName,
      version: newerPrompt.version,
      versionSpec: "latest",
    });
  } else if (syncResult.action === "conflict") {
    if (conflictResolution === "remote") {
      actionText = "Pulled";
      result.fetched.push({
        name: promptName,
        version: syncResult.conflictInfo?.remoteVersion ?? 0,
        versionSpec: "latest",
      });
    } else {
      actionText = "Pushed";
      result.pushed.push({
        name: promptName,
        version: (syncResult.conflictInfo?.remoteVersion ?? 0) + 1,
      });
    }
  } else if (syncResult.action === "up_to_date") {
    actionText = "Up-to-date";
    result.unchanged.push(promptName);
  } else {
    const actionMap: Record<SyncAction, string> = {
      created: "Created",
      updated: "Updated",
      conflict: "Conflict resolved",
      up_to_date: "Up to date",
    };
    actionText = actionMap[syncResult.action as SyncAction] || "Pushed";
    result.pushed.push({
      name: promptName,
      version: syncResult.prompt?.version ?? 0,
    });
  }
  return actionText;
};

/** Whether a local file already says everything it can say about the server's prompt. */
const hasSameContent = ({
  localConfig,
  serverFile,
}: {
  localConfig: LocalPromptConfig;
  serverFile: ReturnType<typeof localFileFrom>;
}): boolean =>
  isDeepStrictEqual(configDataFrom(serverFile), configDataFrom(localConfig)) &&
  isDeepStrictEqual(serverFile.parameters ?? {}, localConfig.parameters ?? {});

/**
 * `up_to_date` also answers a file nobody edited while the server moved on. Brings the newer
 * version into the file, unless the file cannot hold it: `skipped` keeps the old lock then, so
 * the server still knows which version the file has.
 */
const pullNewerVersion = ({
  promptName,
  filePath,
  localConfig,
  pushedText,
  syncResult,
  currentVersion,
  forceResolution,
  pushSpinner,
}: {
  promptName: string;
  filePath: string;
  localConfig: LocalPromptConfig;
  pushedText: string;
  syncResult: PromptSyncResult;
  currentVersion: number | undefined;
  forceResolution?: "local" | "remote";
  pushSpinner: Ora;
}): "none" | "pulled" | "skipped" => {
  const { action, prompt } = syncResult;
  if (action !== "up_to_date" || !prompt || prompt.version === currentVersion) return "none";

  const remote = remotePromptFromResponse(prompt);
  const fields = fieldsNotKept({ promptName, remote });
  const isTaken = fields.length === 0 || forceResolution === "remote";
  if (fields.length > 0) {
    pushSpinner.stop();
    warnNotKept({ promptName, version: prompt.version, fields, isTaken });
    pushSpinner.start();
  }
  if (!isTaken) return "skipped";
  if (hasSameContent({ localConfig, serverFile: localFileFrom({ promptName, remote }) })) {
    return "none";
  }
  if (FileManager.readPromptFile(filePath) !== pushedText) {
    throw new Error(
      `${filePath} changed while it was being pushed, so it was left alone. Push again`,
    );
  }
  writeRemotePrompt({ promptName, filePath, remote });
  return "pulled";
};

const pushLocalPrompt = async ({
  promptName,
  filePath,
  lock,
  promptsApiService,
  result,
  forceResolution,
  pushSpinner,
}: {
  promptName: string;
  filePath: string;
  lock: PromptsLock;
  promptsApiService: PromptsApiService;
  result: SyncResult;
  forceResolution?: "local" | "remote";
  pushSpinner: Ora;
}): Promise<void> => {
  const localConfig = FileManager.loadLocalPrompt(filePath);
  const pushedText = FileManager.readPromptFile(filePath);

  const currentVersion = lock.prompts[promptName]?.version;

  const configData = configDataFrom(localConfig);

  const syncResult = await promptsApiService.sync({
    name: promptName,
    configData,
    parameters: localConfig.parameters ?? {},
    localVersion: currentVersion,
    commitMessage: `Synced from local file: ${path.basename(filePath)}`,
  });

  printPromptWarnings({ promptName, answer: syncResult, pushSpinner });

  const relativePath = path.relative(process.cwd(), filePath);

  let conflictResolution: "local" | "remote" | "abort" | null = null;
  if (syncResult.action === "conflict") {
    pushSpinner.stop();
    conflictResolution = await handleConflict(
      promptName,
      syncResult.conflictInfo!,
      forceResolution,
    );
    if (conflictResolution === "abort") {
      result.errors.push({
        name: promptName,
        error: "Push aborted due to conflict",
      });
      return;
    }

    if (conflictResolution === "remote" && syncResult.conflictInfo) {
      const remote = remotePromptFromConflict(syncResult.conflictInfo);
      const fields = fieldsNotKept({ promptName, remote });
      if (fields.length > 0) {
        const version = syncResult.conflictInfo.remoteVersion;
        warnNotKept({ promptName, version, fields, isTaken: true });
      }
      writeRemotePrompt({ promptName, filePath, remote });
    }

    pushSpinner.start();
  }

  const pull = pullNewerVersion({
    promptName,
    filePath,
    localConfig,
    pushedText,
    syncResult,
    currentVersion,
    forceResolution,
    pushSpinner,
  });
  if (pull === "skipped") {
    result.unchanged.push(promptName);
    return;
  }
  const newerPrompt = pull === "pulled" ? syncResult.prompt : undefined;

  const resolved = await recordLockEntry({
    promptName,
    filePath,
    localConfig,
    syncResult,
    conflictResolution,
    lock,
    promptsApiService,
  });
  printPromptWarnings({ promptName, answer: resolved, pushSpinner });
  const actionText = recordAction({
    promptName,
    syncResult,
    conflictResolution,
    newerPrompt,
    result,
  });

  pushSpinner.text = `${actionText} ${chalk.cyan(promptName)} ${chalk.gray(
    `(version ${
      syncResult.prompt?.version ?? syncResult.conflictInfo?.remoteVersion ?? "unknown"
    })`,
  )} ${conflictResolution === "remote" || newerPrompt ? "to" : "from"} ${chalk.gray(relativePath)}`;
};

const warnAboutOrphanFiles = (config: PromptsConfig): void => {
  // Check for orphan local prompt files and show helpful warnings
  const discoveredLocalFiles = FileManager.getLocalPromptFiles();
  const orphanFiles = discoveredLocalFiles.filter((filePath) => {
    const promptName = FileManager.promptNameFromPath(filePath);
    return !config.prompts[promptName];
  });

  if (orphanFiles.length > 0) {
    console.log(
      chalk.yellow(
        `\n⚠ Found ${orphanFiles.length} orphan prompt file${orphanFiles.length > 1 ? "s" : ""}:`,
      ),
    );

    for (const filePath of orphanFiles) {
      const promptName = FileManager.promptNameFromPath(filePath);
      const relativePath = path.relative(process.cwd(), filePath);

      console.log(chalk.yellow(`  ${relativePath}`));
      console.log(chalk.gray(`    Add to prompts.json: "${promptName}": "file:${relativePath}"`));
    }

    console.log(chalk.gray(`\nTip: Add these to prompts.json to include them in push operations.`));
  }
};

/**
 * Core push logic: pushes local prompts to the server.
 * Returns the result and mutates the lock object in place.
 */
export const pushPrompts = async ({
  config,
  lock,
  promptsApiService,
  result,
  forceResolution,
}: {
  config: PromptsConfig;
  lock: PromptsLock;
  promptsApiService: PromptsApiService;
  result: SyncResult;
  forceResolution?: "local" | "remote";
}): Promise<void> => {
  const localFileRefs = Object.entries(config.prompts).filter(([, dependency]) => {
    return typeof dependency === "string" && dependency.startsWith("file:");
  });

  if (localFileRefs.length > 0) {
    const pushSpinner = createSpinner(`Pushing ${localFileRefs.length} local prompts...`).start();

    for (const [promptName, dependency] of localFileRefs) {
      try {
        const filePath = (dependency as string).slice(5); // Remove "file:" prefix
        await pushLocalPrompt({
          promptName,
          filePath,
          lock,
          promptsApiService,
          result,
          forceResolution,
          pushSpinner,
        });
      } catch (error) {
        const errorMessage = formatApiErrorMessage({ error });
        result.errors.push({ name: promptName, error: errorMessage });
      }
    }

    pushSpinner.stop();
  }

  warnAboutOrphanFiles(config);
};

const printPushResults = ({ result, duration }: { result: SyncResult; duration: string }): void => {
  if (result.pushed.length > 0) {
    for (const { name, version } of result.pushed) {
      const localPath = `./prompts/${name}.prompt.yaml`;
      console.log(
        chalk.green(
          `✓ Pushed ${chalk.cyan(name)} ${chalk.gray(
            `(version ${version})`,
          )} from ${chalk.gray(localPath)}`,
        ),
      );
    }
  }

  if (result.fetched.length > 0) {
    for (const { name, version } of result.fetched) {
      console.log(
        chalk.green(
          `✓ Pulled ${chalk.cyan(name)} ${chalk.gray(`(version ${version})`)} into the local file`,
        ),
      );
    }
  }

  if (result.errors.length > 0) {
    for (const { name, error } of result.errors) {
      console.error(chalk.red(`✗ Failed ${chalk.cyan(name)}: ${error}`));
    }
  }

  printPushSummary({ result, duration });
};

const printPushSummary = ({ result, duration }: { result: SyncResult; duration: string }): void => {
  const totalActions = result.fetched.length + result.pushed.length;

  if (totalActions === 0 && result.errors.length === 0) {
    console.log(chalk.gray(`Pushed in ${duration}s, no changes`));
    return;
  }

  const summary = [];
  if (result.pushed.length > 0) summary.push(`${result.pushed.length} pushed`);
  if (result.fetched.length > 0) summary.push(`${result.fetched.length} pulled`);
  if (result.errors.length > 0) summary.push(`${result.errors.length} errors`);

  console.log(chalk.gray(`Pushed ${summary.join(", ")} in ${duration}s`));
};

export const pushCommand = async (options?: {
  forceLocal?: boolean;
  forceRemote?: boolean;
}): Promise<void> => {
  console.log("⬆️  Pushing local prompts...");

  const startTime = Date.now();

  try {
    await resolveCredentials();

    const promptsApiService = new PromptsApiService();

    await ensureProjectInitialized(false);

    const config = FileManager.loadPromptsConfig();
    const lock = FileManager.loadPromptsLock();

    const result: SyncResult = {
      fetched: [],
      pushed: [],
      unchanged: [],
      cleaned: [],
      errors: [],
    };

    let forceResolution: "local" | "remote" | undefined;
    if (options?.forceLocal) {
      forceResolution = "local";
    } else if (options?.forceRemote) {
      forceResolution = "remote";
    }

    await pushPrompts({
      config,
      lock,
      promptsApiService,
      result,
      forceResolution,
    });

    FileManager.savePromptsLock(lock);

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    printPushResults({ result, duration });

    if (result.errors.length > 0) {
      process.exit(1);
    }
  } catch (error) {
    if (error instanceof PromptsError) {
      console.error(chalk.red(`Error: ${error.message}`));
    } else {
      console.error(chalk.red(`Unexpected error: ${formatApiErrorMessage({ error })}`));
    }
    process.exit(1);
  }
};
