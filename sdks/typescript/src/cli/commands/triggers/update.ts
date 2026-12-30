import { resolveCredentials } from "../../utils/apiKey.ts";
import { commandValidationError } from "../../utils/errorOutput.ts";
import { failSpinnerFromResponse } from "../../utils/failFromResponse.ts";
import type { CommandResult } from "../../utils/output.ts";
import { createSpinner } from "../../utils/spinner.ts";
import { failSpinner } from "../../utils/spinnerError.ts";
import { parseJsonFlags } from "./parseJsonObject.ts";
import { slackShorthands } from "./slackShorthands.ts";
import type { TriggerRecord } from "./summary.ts";
import { triggerRequest } from "./triggerRequest.ts";

type UpdateTriggerOptions = {
  name?: string;
  active?: string;
  message?: string;
  alertType?: string;
  filters?: string;
  filterQuery?: string;
  query?: string;
  monitorId?: string;
  actionParams?: string;
  slackConnection?: string;
  slackChannel?: string;
  graphAlert?: string;
  valueAlert?: string;
  report?: string;
  cadence?: string;
};

/**
 * Returns the updated trigger rather than printing it: the output port renders
 * it in whatever format the caller asked for (utils/output.ts).
 */
export const updateTriggerCommand = async (
  id: string,
  options: UpdateTriggerOptions,
): Promise<CommandResult | void> => {
  await resolveCredentials();

  const spinner = createSpinner(`Updating trigger "${id}"...`).start();
  const flags = parseJsonFlags({ options, spinner, action: "update trigger" });

  try {
    const body = updateBodyOf({ options, flags });

    if (Object.keys(body).length === 0) {
      failSpinner({
        spinner,
        error: commandValidationError(
          "No fields to update. Use --name, --active, --message, --alert-type, --filters, --filter-query, --query, --monitor-id, --action-params, --slack-connection, --slack-channel, --graph-alert, --value-alert, --report or --cadence.",
        ),
        action: "update trigger",
      });
      process.exit(1);
    }

    const response = await triggerRequest({
      path: `/${encodeURIComponent(id)}`,
      method: "PATCH",
      body,
    });

    if (!response.ok) {
      await failSpinnerFromResponse({ spinner, response, action: "update trigger" });
      process.exit(1);
    }

    const trigger: TriggerRecord = await response.json();
    spinner.succeed(`Trigger "${trigger.name}" updated`);

    return {
      data: trigger,
      table: () => {
        // Nothing further to print: the spinner line above was the whole
        // human output before the migration, and stays so.
      },
    };
  } catch (error) {
    failSpinner({
      spinner,
      error,
      action: "update trigger",
    });
    process.exit(1);
  }
};

/** The PATCH body: only the fields the command was given. */
function updateBodyOf({
  options,
  flags,
}: {
  options: UpdateTriggerOptions;
  flags: ReturnType<typeof parseJsonFlags>;
}): Record<string, unknown> {
  return { ...scalarFieldsOf(options), ...jsonFieldsOf({ options, flags }) };
}

function scalarFieldsOf(options: UpdateTriggerOptions): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (options.name) body.name = options.name;
  if (options.active !== undefined) body.active = options.active === "true";
  if (options.message !== undefined) body.message = options.message || null;
  if (options.alertType) body.alertType = options.alertType;
  if (options.cadence) body.notificationCadence = options.cadence;
  if (options.filterQuery !== undefined) body.filterQuery = options.filterQuery || null;
  if (options.query !== undefined) body.query = options.query || null;
  if (options.monitorId !== undefined) body.monitorId = options.monitorId || null;
  return body;
}

function jsonFieldsOf({
  options,
  flags,
}: {
  options: UpdateTriggerOptions;
  flags: ReturnType<typeof parseJsonFlags>;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (flags.filters) body.filters = flags.filters;
  // The delivery configuration this automation should have from now on: it
  // replaces the stored one rather than merging into it. A credential the
  // read hid comes back as `[redacted]`; send that to keep the stored value.
  const slack = slackShorthands(options);
  if (flags.actionParams || Object.keys(slack).length > 0) {
    body.actionParams = { ...flags.actionParams, ...slack };
  }
  if (flags.graphAlert) body.graphAlert = flags.graphAlert;
  if (flags.valueAlert) body.valueAlert = flags.valueAlert;
  if (flags.report) body.report = flags.report;
  return body;
}
