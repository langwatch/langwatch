/**
 * Attribute providers: executables in one folder, named by their namespace,
 * that read the hook payload on stdin and print the turn's attributes as JSON.
 * Spec: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { configPath } from "./config";
import {
  isAttributeNamespace,
  mergeSessionAttributes,
  type SessionAttributes,
  sanitizeSessionAttributes,
} from "./session-attributes";

/** The variable that moves the folder, for tests and isolated setups. */
export const ATTRIBUTE_PROVIDERS_DIR_VAR = "LANGWATCH_ATTRIBUTE_PROVIDERS_DIR";

/** How long one provider has to answer. */
export const PROVIDER_TIMEOUT_MS = 2_000;

/** The most a provider may print; anything longer is not an answer. */
const PROVIDER_MAX_OUTPUT_BYTES = 16 * 1024;

/** The folder providers live in: next to the CLI config, unless moved. */
export function attributeProvidersDir(env: NodeJS.ProcessEnv = process.env): string {
  const moved = env[ATTRIBUTE_PROVIDERS_DIR_VAR]?.trim();
  if (moved) return moved;
  return path.join(path.dirname(configPath()), "attribute-providers");
}

export interface AttributeProvider {
  namespace: string;
  file: string;
}

/**
 * The providers in `dir`: executable regular files whose name is a valid
 * namespace (an extension is ignored, `kanban.sh` is `kanban`). A missing
 * folder is no providers.
 */
export function listAttributeProviders(dir: string): AttributeProvider[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const providers: AttributeProvider[] = [];
  for (const name of names.toSorted()) {
    if (name.startsWith(".")) continue;
    const namespace = name.replace(/\.[^.]*$/, "");
    if (!isAttributeNamespace(namespace)) continue;
    const file = path.join(dir, name);
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
    } catch {
      continue;
    }
    if (providers.some((provider) => provider.namespace === namespace)) continue;
    providers.push({ namespace, file });
  }
  return providers;
}

/** Runs one provider and returns what it printed; '' on any failure. */
export type ProviderRunner = (params: {
  file: string;
  input: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}) => Promise<string>;

/** The real runner: a child process, stdin in, stdout out, killed at the deadline. */
export const runProviderProcess: ProviderRunner = ({ file, input, timeoutMs, env }) =>
  new Promise((resolve) => {
    let output = "";
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [], { stdio: ["pipe", "pipe", "ignore"], env });
    } catch {
      resolve("");
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish("");
    }, timeoutMs);
    timer.unref();
    let bytes = 0;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
      bytes += Buffer.byteLength(chunk);
      if (bytes > PROVIDER_MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish("");
      }
    });
    child.on("error", () => finish(""));
    child.on("close", (code) => finish(code === 0 ? output : ""));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });

/**
 * Ask every provider about this turn and merge their answers. A provider that
 * fails, times out or prints something that is not a JSON object adds
 * nothing; keys outside its own namespace are dropped.
 */
export async function collectProviderAttributes({
  providers,
  input,
  env,
  run = runProviderProcess,
  timeoutMs = PROVIDER_TIMEOUT_MS,
}: {
  providers: readonly AttributeProvider[];
  input: string;
  env: NodeJS.ProcessEnv;
  run?: ProviderRunner;
  timeoutMs?: number;
}): Promise<SessionAttributes> {
  const answers = await Promise.all(
    providers.map(async (provider) => {
      const printed = await run({ file: provider.file, input, timeoutMs, env }).catch(() => "");
      try {
        return sanitizeSessionAttributes(JSON.parse(printed), {
          namespace: provider.namespace,
        });
      } catch {
        return {};
      }
    }),
  );
  return mergeSessionAttributes(answers);
}
