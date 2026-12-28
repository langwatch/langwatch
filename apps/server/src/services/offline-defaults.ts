import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

import type { LangwatchPaths } from "../shared/paths.ts";
import { execAndPipe } from "./_pipe-to-bus.ts";
import type { EventBus } from "./event-bus.ts";

/**
 * Defaults that keep an install to the license sync and the usage report,
 * like the images and the chart. Spread first, so the user's .env wins;
 * FORCED_ENV is spread last and has no override.
 */

/**
 * Prisma's version check to checkpoint.prisma.io, which LangWatch never uses. And pnpm's check
 * before `pnpm run`: the prebuilt app, like the image, carries no pnpm-workspace.yaml, so the
 * check fails on catalog: specifiers and tries to install (ADR-180).
 */
export const FORCED_ENV = {
  CHECKPOINT_DISABLE: "1",
  pnpm_config_verify_deps_before_run: "false",
} as const;

/** Where dev/scripts/build-app-archive.sh puts the tokenizer files inside the prebuilt app. */
const SHIPPED_ENCODINGS_DIR = "tiktoken";

type OfflineCacheInput = { paths: Pick<LangwatchPaths, "root">; appRootDir: string };

/**
 * Every tiktoken encoding file, read by the app through TIKTOKENS_PATH. The prebuilt app ships
 * them (ADR-180); a checkout fills the cache.
 */
function tiktokenEncodingsDir({ paths, appRootDir }: OfflineCacheInput): string {
  const inApp = join(appRootDir, SHIPPED_ENCODINGS_DIR);
  return existsSync(inApp) ? inApp : join(paths.root, "cache", "tiktoken-encodings");
}

/**
 * Defaults for the app, the workers and the migrations. Node's compile cache keeps the
 * compiled modules between starts, so a second start skips most of the compile.
 */
export function appOfflineEnv(input: OfflineCacheInput): Record<string, string> {
  return {
    TIKTOKENS_PATH: tiktokenEncodingsDir(input),
    NODE_COMPILE_CACHE: join(input.paths.root, "cache", "node-compile"),
  };
}

/**
 * Defaults for nlpgo: the model catalog the app ships with decides the name each model takes
 * its output limit as.
 */
export function nlpgoOfflineEnv({ appRootDir }: { appRootDir: string }): Record<string, string> {
  return {
    LANGWATCH_MODEL_CATALOG_DIR: join(
      appRootDir,
      "modules",
      "model-provider",
      "contract",
      "src",
      "catalog",
    ),
  };
}

/**
 * The encoding files named in tiktoken's registry that `dir` does not hold
 * yet, by the basename the app's tokenizer reads them under.
 */
function missingTiktokenEncodings({
  dir,
  registryPath,
}: {
  dir: string;
  registryPath: string;
}): string[] {
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Record<string, unknown>;
  const files = new Set<string>();
  const collect = (node: Record<string, unknown>) => {
    for (const value of Object.values(node)) {
      if (typeof value === "string" && value.startsWith("https://")) {
        files.add(basename(value));
      } else if (value && typeof value === "object") {
        collect(value as Record<string, unknown>);
      }
    }
  };
  collect(registry);
  return [...files].filter((file) => !existsSync(join(dir, file)));
}

/**
 * How long a tokenizer fill may run before it is killed. A fill that stalls on
 * the network then fails like any other, and the install goes on.
 */
const PREPARE_TIMEOUT_MS = 5 * 60_000;

/**
 * Downloads the tiktoken encoding files once, as the image build does; the prebuilt app
 * already holds them. A failed download does not fail the install: the app fetches on first use.
 */
export async function ensureTiktokenEncodings({
  paths,
  bus,
  appRootDir,
}: {
  paths: Pick<LangwatchPaths, "root">;
  bus: EventBus;
  appRootDir: string;
}): Promise<void> {
  const service = "prepare:langwatch";
  const dir = tiktokenEncodingsDir({ paths, appRootDir });
  // The prebuilt app ships the files; only a checkout fills its own cache.
  if (dir.startsWith(appRootDir)) return;
  // The package that depends on tiktoken, where the image runs the same script.
  const workerDir = join(appRootDir, "modules", "trace", "process");
  try {
    const registryPath = createRequire(join(workerDir, "package.json")).resolve(
      "tiktoken/registry.json",
    );
    if (missingTiktokenEncodings({ dir, registryPath }).length === 0) return;

    await execAndPipe({
      bus,
      service,
      bin: process.execPath,
      args: [join(appRootDir, "dev", "scripts", "download-tiktoken-encodings.mjs"), dir],
      logsDir: join(paths.root, "logs"),
      options: { cwd: workerDir, timeout: PREPARE_TIMEOUT_MS },
    });
  } catch (err) {
    bus.emit({
      type: "log",
      service,
      stream: "stderr",
      isNotice: true,
      line: `could not pre-download the tokenizer files, they will be fetched on first use: ${firstLine(err)}`,
    });
  }
}

function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "";
}
