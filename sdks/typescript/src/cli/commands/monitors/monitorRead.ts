import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import { MonitorsApiService } from "@/client-sdk/services/monitors";
import { scopedApiKey } from "@/internal/credentialContext";

import { resolveCredentials } from "../../utils/apiKey";
import { failSpinnerFromResponse } from "../../utils/failFromResponse";
import { parsePositiveIntOrNull } from "../../utils/positiveInt";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { findMonitor, type MonitorRow } from "./findMonitor";
import { refuseFlag } from "./queryFlags";

/** A whole number from a flag, refused by name outside its range before any request. */
export const readWholeNumber = ({
  flag,
  value,
  max,
}: {
  flag: string;
  value: string | undefined;
  max: number;
}): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = parsePositiveIntOrNull(value);
  if (parsed === null || parsed > max) {
    return refuseFlag(`--${flag} must be a whole number from 1 to ${max}, not "${value}"`, [flag]);
  }
  return parsed;
};

/** The monitor a reference names and one read of it; a failure is reported and exits. */
export const readMonitor = async <Monitor extends MonitorRow, Answer>({
  reference,
  what,
  progress = `Fetching the ${what} of "${reference}"`,
  action = `fetch the ${what}`,
  read,
}: {
  reference: string;
  /** What is read, as the spinner and a failure name it, e.g. "results". */
  what: string;
  /** The spinner's words, when the command does more than read. */
  progress?: string;
  /** What a failure names. */
  action?: string;
  read: (input: { service: MonitorsApiService; monitor: Monitor }) => Promise<Answer>;
}): Promise<{ monitor: Monitor; answer: Answer }> => {
  await resolveCredentials();
  const apiKey = scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
  const endpoint = resolveControlPlaneUrl();
  const spinner = createSpinner(`${progress}...`).start();
  try {
    const found = await findMonitor<Monitor>({ endpoint, apiKey, reference });
    if ("failed" in found) {
      await failSpinnerFromResponse({ spinner, response: found.failed, action: "fetch monitor" });
      process.exit(1);
    }
    const { monitor } = found;
    const answer = await read({ service: new MonitorsApiService({ endpoint }), monitor });
    spinner.succeed(`${monitor.name} (${monitor.id})`);
    return { monitor, answer };
  } catch (error) {
    failSpinner({ spinner, error, action });
    process.exit(1);
  }
};
