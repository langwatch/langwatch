import chalk from "chalk";

import {
  type VirtualKey,
  VirtualKeysApiService,
} from "@/client-sdk/services/virtual-keys/virtual-keys-api.service";

import { resolveCredentials } from "../../utils/apiKey";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { formatScope, formatStatus, virtualKeyDetailUrl } from "./_shared";

/** The secret is write-only: a read carries its kind, base URL and models only. */
function printProviderCredential(credential: VirtualKey["provider_credential"]): void {
  if (!credential) return;
  const details = [credential.base_url, credential.models?.join(", ")].filter(Boolean).join(", ");
  console.log(
    `${chalk.bold("Provider key:")}   ${credential.kind}${details ? ` (${details})` : ""}`,
  );
}

/**
 * Returns the virtual key rather than printing it (output port renders
 * per-format). The read model carries no secret -- only `display_prefix`,
 * what the human view shows -- so it's safe for a machine caller.
 */
export const getVirtualKeyCommand = async (id: string): Promise<CommandResult | void> => {
  await resolveCredentials();

  const service = new VirtualKeysApiService();
  const spinner = createSpinner(`Fetching virtual key "${id}"...`).start();

  try {
    const vk = await service.get(id);

    spinner.succeed(`Fetched virtual key "${chalk.cyan(vk.name)}"`);

    return {
      data: vk,
      table: () => {
        console.log();
        console.log(`${chalk.bold("ID:")}             ${vk.id}`);
        console.log(`${chalk.bold("Name:")}           ${chalk.cyan(vk.name)}`);
        if (vk.description) {
          console.log(`${chalk.bold("Description:")}    ${vk.description}`);
        }
        console.log(`${chalk.bold("Status:")}         ${formatStatus(vk.status)}`);
        console.log(`${chalk.bold("Purpose:")}        ${vk.purpose}`);
        console.log(`${chalk.bold("Prefix:")}         ${vk.display_prefix}...`);
        console.log(`${chalk.bold("Principal:")}      ${vk.principal_user_id ?? chalk.gray("—")}`);
        console.log(
          `${chalk.bold("Scopes:")}         ${vk.scopes.map(formatScope).join(", ") || chalk.gray("—")}`,
        );
        if (vk.trace_project_id) {
          // The key keeps tracing into a deleted project on purpose, so the
          // only way anyone finds out is if the read says so.
          const deletedSuffix = vk.trace_project_archived ? ` ${chalk.yellow("(deleted)")}` : "";
          console.log(`${chalk.bold("Trace project:")}  ${vk.trace_project_id}${deletedSuffix}`);
        }
        console.log(`${chalk.bold("Routing mode:")}   ${vk.routing_mode}`);
        printProviderCredential(vk.provider_credential);
        console.log(
          `${chalk.bold("Routing policy:")} ${vk.routing_policy_id ?? chalk.gray("(none)")}`,
        );
        console.log(`${chalk.bold("Created:")}        ${new Date(vk.created_at).toLocaleString()}`);
        if (vk.last_used_at) {
          console.log(
            `${chalk.bold("Last used:")}      ${new Date(vk.last_used_at).toLocaleString()}`,
          );
        }
        if (vk.revoked_at) {
          console.log(
            `${chalk.bold("Revoked:")}        ${chalk.red(new Date(vk.revoked_at).toLocaleString())}`,
          );
        }
        const detailUrl = virtualKeyDetailUrl(vk.id);
        if (detailUrl) {
          console.log(`${chalk.bold("View in UI:")}     ${chalk.cyan(detailUrl)}`);
        }
        console.log();
        console.log(chalk.bold("Config:"));
        console.log(JSON.stringify(vk.config, null, 2));
        console.log();
      },
    };
  } catch (error) {
    failSpinner({ spinner, error, action: "fetch virtual key" });
    process.exit(1);
  }
};
