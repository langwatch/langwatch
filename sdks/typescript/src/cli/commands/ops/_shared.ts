import { parseHandledError } from "@langwatch/handled-error/langwatch-handled-error";
import chalk from "chalk";

import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { formatApiErrorMessage } from "../../../client-sdk/services/_shared/format-api-error";
import { isLangWatchHandledError, LangWatchHandledError } from "../../../internal/api/errors";
import { getEndpoint } from "../../utils/endpoint";
import { commandAuthError } from "../../utils/errorOutput";
import { printOpsSessionNotice } from "../../utils/identityNotice";
import {
  forgetPendingRequest,
  loadRequesterKey,
  isSameOrigin,
  OPS_REQUESTER_KEY_ENV,
  readOpsSession,
  removeOpsSession,
} from "../../utils/opsSession";

/** A local "not authorised yet" refusal, thrown as an Error so stacks and catches keep working. */
export const opsAuthError = (message: string): Error =>
  Object.assign(new Error(message), commandAuthError(message));

/** The requester key from `ops setup`, or the environment; refuses when neither holds one. */
export const requireRequesterKey = (): string => {
  const key = loadRequesterKey() ?? process.env[OPS_REQUESTER_KEY_ENV]?.trim();
  if (key) return key;
  throw opsAuthError(
    `No ops requester key. Copy it from the Ops agents page and run \`pbpaste | langwatch ops setup\`, or set ${OPS_REQUESTER_KEY_ENV}.`,
  );
};

/** A live time-boxed operator lease on this endpoint, or null (the one-write flow then runs). */
export const liveLease = (): { opsToken: string; endpoint: string } | null => {
  const state = readOpsSession();
  if (state.kind !== "live") return null;
  const { scopes, opsToken, endpoint } = state.session;
  if (!scopes.includes("ops:lease") || !opsToken) return null;
  return isSameOrigin({ a: endpoint, b: getEndpoint() }) ? { opsToken, endpoint } : null;
};

const LEASE_GONE_CODES = new Set(["not_found", "staff_access_revoked", "staff_access_expired"]);

/**
 * Posts on a live lease. A lease the platform no longer accepts (revoked or ended) is forgotten,
 * so the next run asks for a one-write approval instead of failing on the same file (ADR-219).
 */
export const postOnLease = async <T>({
  lease,
  path,
  body,
}: {
  lease: { opsToken: string; endpoint: string };
  path: string;
  body: unknown;
}): Promise<T> => {
  try {
    return await staffAccessFetch<T>({
      method: "POST",
      path,
      bearer: lease.opsToken,
      body,
      endpoint: lease.endpoint,
    });
  } catch (error) {
    if (!isLangWatchHandledError(error) || !LEASE_GONE_CODES.has(error.code)) throw error;
    removeOpsSession();
    throw opsAuthError(
      "The lease was revoked or ended, and its session file was removed. Run the command again " +
        "to ask for a one-write approval, or ask for a new lease with " +
        "`langwatch ops access request --scope ops:lease`.",
    );
  }
};

/** Under a lease the approved reason is recorded; a --reason given anyway is said to be unused. */
export const noteLeaseReason = (reason: string | undefined): void => {
  if (!reason?.trim()) return;
  console.error(
    chalk.gray(
      "Note: under a lease, the lease's reason is what is recorded; --reason is not sent.",
    ),
  );
};

/** One lease call names at most this many subjects (ADR-219). */
export const LEASE_BATCH_MAX = 10;

/** The live session's ops token, for the `ops:read` routes. */
export const requireOpsToken = (): { opsToken: string; endpoint: string } => {
  const state = readOpsSession();
  if (state.kind === "live" && state.session.opsToken) {
    printOpsSessionNotice({
      requestId: state.session.requestId,
      organizationId: state.session.organizationId,
      expiresAt: state.session.expiresAt,
    });
    return { opsToken: state.session.opsToken, endpoint: state.session.endpoint };
  }
  const reasons: Record<typeof state.kind, string> = {
    expired: "The ops session expired.",
    live: "The ops session was not granted the ops:read scope.",
    none: "There is no ops session.",
    invalid: "The ops session file could not be read.",
  };
  const why = reasons[state.kind];
  throw opsAuthError(
    `${why} Run \`langwatch ops access request --scope ops:read --reason "<why>"\` first.`,
  );
};

/** Calls a staff-access route and answers its JSON, throwing the platform's own error. */
export const staffAccessFetch = async <T>({
  method,
  path,
  bearer,
  body,
  endpoint = getEndpoint(),
  signal,
}: {
  method: "GET" | "POST";
  path: string;
  bearer: string;
  body?: unknown;
  endpoint?: string;
  signal?: AbortSignal;
}): Promise<T> => {
  const url = `${endpoint.replace(/\/+$/, "")}${path}`;
  const response = await langwatchFetch(url, {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
  const raw = await response.text();
  let parsed: unknown = raw;
  try {
    parsed = raw === "" ? {} : (JSON.parse(raw) as unknown);
  } catch {
    parsed = raw;
  }
  if (response.ok) return parsed as T;
  const message = formatApiErrorMessage({
    error: parsed,
    options: { status: response.status },
  });
  const operation = `${method} ${path}`;
  const handled = parseHandledError({ status: response.status, body: parsed });
  // The platform masks a server error it does not name, so a staff code at 5xx is its answer.
  if (handled.isHandled || handled.code.startsWith("staff_")) {
    throw new LangWatchHandledError({ handled, body: parsed, operation, message });
  }
  // The status goes along, or a masked server error reads as a network failure.
  throw Object.assign(new Error(`${operation} failed: ${message}`), { status: response.status });
};

/** How often a waiting request asks whether it was decided. */
export const OPS_POLL_INTERVAL_MS = 2_000;

export interface RequestStatus {
  status: string;
  expiresAt?: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls the request until it is decided or its approval window closes. A failed read keeps it
 * polling, and each distinct failure is said once on stderr so an outage is never silent.
 */
export const waitForDecision = async ({
  requestId,
  endpoint,
  requesterKey,
  expiresAt,
}: {
  requestId: string;
  endpoint: string;
  requesterKey: string;
  expiresAt: string;
}): Promise<string> => {
  const deadline = Date.parse(expiresAt);
  let lastFailure: string | undefined;
  for (;;) {
    const current = await pollStatus({ requestId, endpoint, requesterKey });
    if ("failure" in current) {
      if (current.failure !== lastFailure) {
        console.error(
          chalk.yellow(`Could not read request ${requestId} (${current.failure}); still waiting.`),
        );
      }
      lastFailure = current.failure;
    } else if (current.status !== "pending") {
      return current.status;
    }
    if (Number.isFinite(deadline) && Date.now() >= deadline) return "expired";
    await sleep(OPS_POLL_INTERVAL_MS);
  }
};

/** One status read; a failed read the platform did not refuse by name answers its failure. */
const pollStatus = async ({
  requestId,
  endpoint,
  requesterKey,
}: {
  requestId: string;
  endpoint: string;
  requesterKey: string;
}): Promise<RequestStatus | { failure: string }> => {
  try {
    return await staffAccessFetch<RequestStatus>({
      method: "GET",
      path: `/api/staff-access/requests/${encodeURIComponent(requestId)}`,
      bearer: requesterKey,
      endpoint,
    });
  } catch (error) {
    if (isLangWatchHandledError(error) && error.httpStatus < 500) throw error;
    return { failure: error instanceof Error ? error.message : String(error) };
  }
};

export const refuseUndecided = ({
  requestId,
  status,
}: {
  requestId: string;
  status: string;
}): never => {
  forgetPendingRequest({ requestId });
  if (status === "denied") throw opsAuthError(`Request ${requestId} was denied.`);
  if (status === "expired") {
    throw opsAuthError(`Request ${requestId} expired before it was approved. Request again.`);
  }
  throw opsAuthError(`Request ${requestId} is ${status}; it cannot be redeemed.`);
};
