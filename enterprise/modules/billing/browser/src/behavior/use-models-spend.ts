/**
 * The two reads of the Usage page's models card: the month's spend on LangWatch's own models, and
 * what is left of the free allowance. Each is its own read, so one failing leaves the other shown.
 */
import { isForbiddenAnswer } from "@langwatch/browser-host/session-version";
import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";

import { modelsMonthWindow } from "../model/usage-models-spend.ts";
import { billingApi } from "./billing-api.ts";

/**
 * One figure of the card: on its way, not for this reader (or not offered), not readable now, or
 * read.
 */
export type ModelsFigure<Value> =
  | { state: "loading" }
  | { state: "forbidden" }
  | { state: "unavailable"; retry: () => void }
  | { state: "read"; value: Value };

type Read<Data> = {
  data: Data | undefined;
  error: unknown;
  isPending: boolean;
  isError: boolean;
  refetch: () => unknown;
};

/** True for a tRPC client failure the server answered 404. */
function isNotFoundAnswer(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("data" in error)) return false;
  const { data } = error;
  return (
    typeof data === "object" && data !== null && "httpStatus" in data && data.httpStatus === 404
  );
}

function figureOf<Data, Value>({
  read,
  valueOf,
  isNotOffered = () => false,
}: {
  read: Read<Data>;
  valueOf: (data: Data) => Value;
  /** An answer that says this figure does not exist for the reader, as a refusal does. */
  isNotOffered?: (error: unknown) => boolean;
}): ModelsFigure<Value> {
  if (read.isError && (isForbiddenAnswer(read.error) || isNotOffered(read.error))) {
    return { state: "forbidden" };
  }
  if (read.isError || (!read.isPending && read.data === undefined)) {
    return { state: "unavailable", retry: () => void read.refetch() };
  }
  if (read.data === undefined) return { state: "loading" };
  return { state: "read", value: valueOf(read.data) };
}

export function useModelsSpend({ organizationId }: { organizationId: string }): {
  spent: ModelsFigure<{ usd: number; isPartial: boolean }>;
  allowance: ModelsFigure<{ budgetUsd: number; remainingUsd: number; isMonthly?: boolean } | null>;
} {
  // One clock read per mount, so the window does not move under the query key.
  const [window] = useState(() => modelsMonthWindow({ nowMs: nowEpochMs() }));
  const enabled = organizationId !== "";
  const usage = billingApi.gatewayUsage.langwatchModels.useQuery(
    { organizationId, ...window },
    { enabled, refetchOnWindowFocus: false },
  );
  const allowance = billingApi.instantEval.freeAllowance.useQuery(
    { organizationId },
    { enabled, refetchOnWindowFocus: false },
  );
  return {
    spent: figureOf({
      read: usage,
      // The spend service answers 404 while the Models release flag is off for the organisation.
      isNotOffered: isNotFoundAnswer,
      valueOf: (data) => ({
        usd: Number(data.totalUsd),
        isPartial: data.coverage !== "organization",
      }),
    }),
    allowance: figureOf({ read: allowance, valueOf: (data) => data.allowance }),
  };
}
