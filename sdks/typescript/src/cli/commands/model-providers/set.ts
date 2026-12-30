import chalk from "chalk";

import { ModelProvidersApiService } from "@/client-sdk/services/model-providers/model-providers-api.service";

import { resolveCredentials } from "../../utils/apiKey";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import {
  CustomKeyInputError,
  customKeysFromEnv,
  parseCustomKeyAssignment,
  parseCustomKeyLines,
} from "./custom-keys";

export type ModelProviderScope = "project" | "organization";

/** The flags that name credential fields, shared by `set` and `create`. */
export interface CredentialOptions {
  apiKey?: string;
  customKey?: string[];
  customKeysFromEnv?: string;
  customKeysStdin?: boolean;
}

export interface SetModelProviderOptions extends CredentialOptions {
  enabled?: boolean;
  defaultModel?: string;
  scope?: string;
  id?: string;
}

export interface SetModelProviderDeps {
  env?: Readonly<Record<string, string | undefined>>;
  readStdin?: () => Promise<string>;
}

// Map common provider names to their expected key field
const API_KEY_FIELDS: Record<string, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  azure: "AZURE_API_KEY",
  google: "GOOGLE_API_KEY",
  groq: "GROQ_API_KEY",
  cohere: "COHERE_API_KEY",
};

const readProcessStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
};

export function scopeOf(scope: string | undefined): ModelProviderScope {
  if (scope === undefined || scope === "project") return "project";
  if (scope === "organization") return "organization";
  throw new CustomKeyInputError(`--scope must be "project" or "organization", got "${scope}".`);
}

/** Every credential field the flags name; later sources win over earlier ones. */
export async function incomingKeys({
  provider,
  options,
  deps,
}: {
  provider: string;
  options: CredentialOptions;
  deps: SetModelProviderDeps;
}): Promise<Record<string, string>> {
  const keys: Record<string, string> = {};
  if (options.apiKey) {
    keys[API_KEY_FIELDS[provider] ?? `${provider.toUpperCase()}_API_KEY`] = options.apiKey;
  }
  if (options.customKeysFromEnv !== undefined) {
    Object.assign(
      keys,
      customKeysFromEnv({ names: options.customKeysFromEnv, env: deps.env ?? process.env }),
    );
  }
  if (options.customKeysStdin) {
    Object.assign(keys, parseCustomKeyLines(await (deps.readStdin ?? readProcessStdin)()));
  }
  for (const assignment of options.customKey ?? []) {
    const [name, value] = parseCustomKeyAssignment(assignment);
    keys[name] = value;
  }

  return keys;
}

/**
 * Configures a provider at the key's project or, with `--scope organization`,
 * the organization-level row. Credential fields sent are laid over the stored
 * ones, so a field left out keeps its value. Never echoes a credential value.
 */
export const setModelProviderCommand = async (
  provider: string,
  options: SetModelProviderOptions,
  deps: SetModelProviderDeps = {},
): Promise<CommandResult | void> => {
  let scope: ModelProviderScope;
  let keys: Record<string, string>;
  try {
    scope = scopeOf(options.scope);
    if (options.id && scope !== "organization") {
      throw new CustomKeyInputError(
        "--id names an organization-level row: add --scope organization.",
      );
    }
    keys = await incomingKeys({ provider, options, deps });
  } catch (error) {
    if (!(error instanceof CustomKeyInputError)) throw error;
    console.error(chalk.red(`Error: ${error.message}`));
    process.exit(1);
  }

  await resolveCredentials();

  const service = new ModelProvidersApiService();
  const where = scope === "organization" ? " for the organization" : "";
  const spinner = createSpinner(`Configuring model provider "${provider}"${where}...`).start();
  const enabled = options.enabled ?? true;

  try {
    const id = await writeProvider({ service, provider, scope, options, keys, enabled });

    spinner.succeed(`Configured model provider "${chalk.cyan(provider)}"${where}`);

    return {
      data: {
        provider,
        scope,
        ...(id && { id }),
        enabled,
        defaultModel: options.defaultModel ?? null,
        updatedKeys: Object.keys(keys).toSorted(),
      },
      table: () => {
        // The spinner line above is the whole human output.
      },
    };
  } catch (error) {
    failSpinner({ spinner, error, action: "configure model provider" });
    process.exit(1);
  }
};

/** Writes at the chosen scope, the new fields laid over the stored ones; answers the row id. */
async function writeProvider({
  service,
  provider,
  scope,
  options,
  keys,
  enabled,
}: {
  service: ModelProvidersApiService;
  provider: string;
  scope: ModelProviderScope;
  options: SetModelProviderOptions;
  keys: Record<string, string>;
  enabled: boolean;
}): Promise<string | undefined> {
  const hasKeys = Object.keys(keys).length > 0;
  const defaultModel = options.defaultModel ? { defaultModel: options.defaultModel } : {};

  if (scope === "organization") {
    const stored = hasKeys
      ? await storedOrganizationRow({ service, provider, id: options.id })
      : null;
    const saved = await service.setForOrganization(provider, {
      enabled,
      ...(options.id ? { id: options.id } : {}),
      ...(hasKeys ? { customKeys: { ...stored?.customKeys, ...keys } } : {}),
      ...defaultModel,
    });
    return saved.id;
  }

  const stored = hasKeys ? (await service.list())?.[provider] : undefined;
  await service.set(provider, {
    enabled,
    ...(hasKeys ? { customKeys: { ...stored?.customKeys, ...keys } } : {}),
    ...defaultModel,
  });
  return undefined;
}

/**
 * The organization-level row a write lands on, read so its stored fields can be
 * sent back unchanged. Several rows of one provider leave it to the server,
 * which refuses the write and names them.
 */
async function storedOrganizationRow({
  service,
  provider,
  id,
}: {
  service: ModelProvidersApiService;
  provider: string;
  id: string | undefined;
}): Promise<{ customKeys: Record<string, unknown> | null } | null> {
  const { providers } = await service.listForOrganization();
  const matches = providers.filter((row) => (id ? row.id === id : row.provider === provider));

  return matches.length === 1 ? (matches[0] ?? null) : null;
}
