import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import { MonitorsApiService } from "@/client-sdk/services/monitors";

import { resolveCredentials } from "../../utils/apiKey";
import { readCommandError } from "../../utils/errorOutput";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import type { MonitorRow } from "./findMonitor";
import { readMonitor } from "./monitorRead";
import { refuseFlag } from "./queryFlags";
import type { MonitorSubjectFlags } from "./testFlags";

const PAID_RETRY_ADVICE =
  "The test may have run. Running the command again judges again and is a new paid run";

/**
 * A paid request that failed on the way or on the server may have judged already, so the usual
 * advice to try again is replaced. A refusal below 500 was made before any call.
 */
export const withPaidRetryAdvice = (error: unknown): unknown => {
  const domain = readCommandError(error);
  if (domain.httpStatus > 0 && domain.httpStatus < 500) return error;
  return {
    ...domain,
    isLangWatchHandledError: true,
    retryable: false,
    suggestions: [PAID_RETRY_ADVICE, ...(domain.suggestions ?? [])],
  };
};

/**
 * One request about a saved online evaluation, or about the flags alone when none is named. The
 * request is sent once and never repeated: a paid one that is sent again is judged and paid again.
 */
export const runMonitorTest = async <Answer>({
  reference,
  doing,
  action,
  isPaid = false,
  run,
}: {
  reference: string | undefined;
  /** The spinner's words, e.g. "Judging the newest matches". */
  doing: string;
  /** What failed, e.g. "test the online evaluation". */
  action: string;
  /** True when the request makes judge calls. */
  isPaid?: boolean;
  run: (input: { service: MonitorsApiService; saved: { monitorId?: string } }) => Promise<Answer>;
}): Promise<{ monitor: MonitorRow | undefined; answer: Answer }> => {
  const send: typeof run = async (input) => {
    try {
      return await run(input);
    } catch (error) {
      throw isPaid ? withPaidRetryAdvice(error) : error;
    }
  };
  if (reference !== undefined) {
    return readMonitor<MonitorRow, Answer>({
      reference,
      what: "online evaluation",
      progress: doing,
      action,
      read: ({ service, monitor }) => send({ service, saved: { monitorId: monitor.id } }),
    });
  }
  await resolveCredentials();
  const spinner = createSpinner(`${doing}...`).start();
  try {
    const service = new MonitorsApiService({ endpoint: resolveControlPlaneUrl() });
    const answer = await send({ service, saved: {} });
    spinner.succeed("Done");
    return { monitor: undefined, answer };
  } catch (error) {
    failSpinner({ spinner, error, action });
    process.exit(1);
  }
};

/** Refuses a command that names neither a saved evaluation nor what to run in its place. */
export const refuseWithoutSubject = ({
  reference,
  flags,
  needsQuery,
  needsJudge,
}: {
  reference: string | undefined;
  flags: MonitorSubjectFlags;
  needsQuery: boolean;
  needsJudge: boolean;
}): void => {
  if (reference !== undefined) return;
  if (needsQuery && flags.query === undefined && flags.queryFile === undefined) {
    refuseFlag("Name an online evaluation, or pass --query or --query-file", ["query"]);
  }
  if (needsJudge && flags.evaluatorId === undefined && flags.evaluatorType === undefined) {
    refuseFlag("Name an online evaluation, or pass --evaluator-id or --evaluator-type", [
      "evaluatorId",
    ]);
  }
};
