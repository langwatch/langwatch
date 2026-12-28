import chalk from "chalk";

import { ModelProvidersApiService } from "@/client-sdk/services/model-providers/model-providers-api.service";

import { resolveCredentials } from "../../utils/apiKey";
import { formatTable } from "../../utils/formatting";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { CustomKeyInputError } from "./custom-keys";
import { type ModelProviderScope, scopeOf } from "./set";

export interface ListModelProvidersOptions {
  scope?: string;
}

/** One table row's source: what both scopes publish about a provider. */
interface ListedProvider {
  provider: string;
  name?: string;
  enabled: boolean;
  customKeys: Record<string, unknown> | null;
  updatedAt?: string;
}

/** `2026-12-04T17:18:09.123Z` reads `2026-12-04 17:18 UTC`; a registry default was never saved. */
export function formatUpdatedAt(updatedAt: string | undefined): string {
  if (!updatedAt) return "—";
  return `${updatedAt.slice(0, 16).replace("T", " ")} UTC`;
}

async function fetchProviders({
  service,
  scope,
}: {
  service: ModelProvidersApiService;
  scope: ModelProviderScope;
}): Promise<{ data: unknown; rows: ListedProvider[] }> {
  if (scope === "organization") {
    const answer = await service.listForOrganization();
    return { data: answer, rows: answer.providers };
  }

  const answer = await service.list();
  return {
    data: answer,
    rows: Object.entries(answer).map(([key, provider]) => ({
      ...provider,
      provider: provider.provider ?? key,
    })),
  };
}

function hasKeys(provider: ListedProvider): boolean {
  return !!provider.customKeys && Object.keys(provider.customKeys).length > 0;
}

function providerLabel(provider: ListedProvider): string {
  if (!provider.name || provider.name === provider.provider) return provider.provider;
  return `${provider.provider} (${provider.name})`;
}

function printProviderTable({
  rows,
  scope,
}: {
  rows: ListedProvider[];
  scope: ModelProviderScope;
}): void {
  const scopeFlag = scope === "organization" ? " --scope organization" : "";
  if (rows.length === 0) {
    console.log();
    console.log(chalk.gray("No model providers configured."));
    console.log(chalk.gray("Set one up with:"));
    console.log(chalk.cyan(`  langwatch model-provider set openai${scopeFlag} --enabled true`));
    return;
  }

  console.log();
  formatTable({
    data: rows.map((p) => ({
      Provider: providerLabel(p),
      Enabled: p.enabled ? chalk.green("✓") : chalk.red("✗"),
      "Has Keys": hasKeys(p) ? chalk.green("✓") : chalk.gray("—"),
      Updated: formatUpdatedAt(p.updatedAt),
    })),
    headers: ["Provider", "Enabled", "Has Keys", "Updated"],
    colorMap: {
      Provider: chalk.cyan,
    },
  });
  console.log();
  console.log(
    chalk.gray(
      `Use ${chalk.cyan(`langwatch model-provider set <provider>${scopeFlag} --enabled true`)} to configure a provider`,
    ),
  );
}

/**
 * Returns the providers rather than printing them: the output port renders them in whatever
 * format the caller asked for (utils/output.ts).
 */
export const listModelProvidersCommand = async (
  options: ListModelProvidersOptions = {},
): Promise<CommandResult | void> => {
  let scope: ModelProviderScope;
  try {
    scope = scopeOf(options.scope);
  } catch (error) {
    if (!(error instanceof CustomKeyInputError)) throw error;
    console.error(chalk.red(`Error: ${error.message}`));
    process.exit(1);
  }

  await resolveCredentials();

  const service = new ModelProvidersApiService();
  const where = scope === "organization" ? " for the organization" : "";
  const spinner = createSpinner(`Fetching model providers${where}...`).start();

  try {
    const { data, rows } = await fetchProviders({ service, scope });

    spinner.succeed(`Found ${rows.length} model provider${rows.length !== 1 ? "s" : ""}${where}`);

    return {
      data,
      table: () => printProviderTable({ rows, scope }),
    };
  } catch (error) {
    failSpinner({ spinner, error, action: "fetch model providers" });
    process.exit(1);
  }
};
