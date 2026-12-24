import chalk from "chalk";

import {
  type CreateOrganizationModelProviderBody,
  ModelProvidersApiService,
} from "@/client-sdk/services/model-providers/model-providers-api.service";

import { resolveCredentials } from "../../utils/apiKey";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { CustomKeyInputError } from "./custom-keys";
import { type CredentialOptions, incomingKeys, type SetModelProviderDeps } from "./set";

type CreateScope = NonNullable<CreateOrganizationModelProviderBody["scopes"]>[number];

export interface CreateModelProviderOptions extends Omit<CredentialOptions, "apiKey"> {
  name?: string;
  enabled?: boolean;
  defaultModel?: string;
  scope: string;
  scopeId?: string;
}

/** The team or project the row is for; undefined when it is for the whole organization. */
function targetScopeOf({ scope, scopeId }: CreateModelProviderOptions): CreateScope | undefined {
  if (scope === "organization") {
    if (scopeId) {
      throw new CustomKeyInputError("--scope-id goes with --scope team or --scope project.");
    }
    return undefined;
  }
  if (scope !== "team" && scope !== "project") {
    throw new CustomKeyInputError(
      `--scope must be "organization", "team" or "project", got "${scope}".`,
    );
  }
  if (!scopeId) throw new CustomKeyInputError(`--scope ${scope} needs --scope-id <id>.`);

  return { scopeType: scope === "team" ? "TEAM" : "PROJECT", scopeId };
}

/**
 * Adds a provider row next to any the organization already holds of the same provider, and
 * answers its id. Never changes an existing row and never echoes a credential value.
 */
export const createModelProviderCommand = async (
  provider: string,
  options: CreateModelProviderOptions,
  deps: SetModelProviderDeps = {},
): Promise<CommandResult | void> => {
  let target: CreateScope | undefined;
  let keys: Record<string, string>;
  try {
    target = targetScopeOf(options);
    keys = await incomingKeys({ provider, options, deps });
  } catch (error) {
    if (!(error instanceof CustomKeyInputError)) throw error;
    console.error(chalk.red(`Error: ${error.message}`));
    process.exit(1);
  }

  await resolveCredentials();

  const service = new ModelProvidersApiService();
  const spinner = createSpinner(`Creating model provider "${provider}"...`).start();
  const enabled = options.enabled ?? true;

  try {
    const created = await service.createForOrganization(provider, {
      enabled,
      ...(options.name ? { name: options.name } : {}),
      ...(target ? { scopes: [target] } : {}),
      ...(Object.keys(keys).length > 0 ? { customKeys: keys } : {}),
      ...(options.defaultModel ? { defaultModel: options.defaultModel } : {}),
    });

    spinner.succeed(`Created model provider "${chalk.cyan(created.name)}" (${created.id})`);

    return {
      data: {
        id: created.id,
        provider,
        name: created.name,
        scope: options.scope,
        ...(target && { scopeId: target.scopeId }),
        enabled: created.enabled,
        defaultModel: options.defaultModel ?? null,
        storedKeys: Object.keys(keys).toSorted(),
      },
      table: () => {
        // The spinner line above is the whole human output.
      },
    };
  } catch (error) {
    failSpinner({ spinner, error, action: "create model provider" });
    process.exit(1);
  }
};
