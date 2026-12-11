/**
 * Uses the vanilla tRPC client, not `useMutation` — the request must be
 * abortable, since leaving the workbench mid-query cancels the HTTP call
 * rather than just ignoring the answer. Same seam `spanTreePagedQuery` uses.
 */

import type {
  LangWatchQLQueryResult,
  LangWatchQLRunTelemetryRequest,
  LangWatchQLTimeWindow,
  TraceSource,
} from "@langwatch/analytics-contract";
import { Temporal } from "@langwatch/time";

import type { LangWatchQLExecute } from "../model/lwql-request-controller.ts";
import type { LangWatchQLParameterValue } from "../model/lwql-request-state.ts";
import { browserTimeZone } from "./browser-time-zone.ts";

export interface LangWatchQLQueryInput {
  projectId: string;
  sql: string;
  parameters?: Readonly<Record<string, LangWatchQLParameterValue>>;
  timeWindow?: LangWatchQLTimeWindow;
  sources?: TraceSource[] | null;
  /** Named one by one, never "all". */
  projects?: string[];
  /** The reader's IANA zone, bound to `{dashboard_context_timezone:String}`. */
  timeZone?: string;
  telemetry?: LangWatchQLRunTelemetryRequest | undefined;
}

const isoInstant = (epochMs: number): string =>
  Temporal.Instant.fromEpochMilliseconds(epochMs).toString({ fractionalSecondDigits: 3 });

export interface LangWatchQLQueryTransport {
  mutate(
    input: LangWatchQLQueryInput,
    options?: { signal?: AbortSignal },
  ): Promise<LangWatchQLQueryResult>;
}

/**
 * Binds an executor to one project, over the app's typed tRPC mutation as a named transport port;
 * the request machine only knows a submission can be aborted. A run naming no projects reads the
 * bound one; it never sends "all", whose list holds other members' personal projects (ADR-003).
 */
export function createLangWatchQLExecute({
  transport,
  projectId,
}: {
  transport: LangWatchQLQueryTransport;
  projectId: string;
}): LangWatchQLExecute {
  return ({ timeWindow, sources, projects, timeZone, ...request }, { signal }) =>
    transport.mutate(
      {
        ...request,
        // The browser's clock unless the request names one: a widget buckets by its reader's day.
        timeZone: timeZone ?? browserTimeZone(),
        // The wire takes plain arrays, the draft holds read-only ones.
        ...(sources === undefined ? {} : { sources: sources === null ? null : [...sources] }),
        ...(projects === undefined ? {} : { projects: [...projects] }),
        // ISO instants on the wire, milliseconds in the draft: the draft
        // compares snapshots by value, and the endpoint reads a window.
        ...(timeWindow
          ? {
              timeWindow: {
                start: isoInstant(timeWindow.start),
                end: isoInstant(timeWindow.end),
              },
            }
          : {}),
        // `projectId` goes last so the bound project wins: spreading it first
        // let any `projectId` carried on the request override the project this
        // executor is bound to, which is the one thing the binding prevents.
        projectId,
      },
      { signal },
    );
}
