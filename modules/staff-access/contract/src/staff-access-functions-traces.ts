/**
 * The trace ops functions (ADR-202, amendment 2026-12-01): the platform's own traces, read from
 * Tempo with TraceQL the caller writes. Ids, patterns, states, codes and times only.
 * Spec: modules/staff-access/specs/staff-access-functions-traces.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  SCAN_PAGES,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

export const STAFF_ACCESS_TRACE_LIMITS = {
  maxQueryLength: 4_000,
  /** The longest window one read covers, in seconds. */
  maxWindowSeconds: 24 * 60 * 60,
  defaultWindowSeconds: 60 * 60,
  /** How long Tempo keeps a trace. */
  retentionHours: 72,
  maxTraces: 100,
  defaultTraces: 20,
  maxSpansPerTrace: 100,
  defaultSpansPerTrace: 3,
  /** Spans read for one answer, before paging. */
  maxSpans: 1_000,
  maxSeries: 200,
  maxMetricsWindowSeconds: 6 * 60 * 60,
  minStepSeconds: 60,
  /** One query in flight for a session, whichever process runs it. */
  maxQueriesPerSession: 1,
  maxQueriesPerProcess: 2,
  /** The longest one read takes. */
  timeoutMs: 10_000,
  /** The longest address sent, below the 8 KiB a proxy commonly takes. */
  maxSentLength: 6_000,
  /** The most bytes read of one answer. */
  maxBytes: 8 * 1024 * 1024,
} as const;

/** The year 2100, past any time a trace can have. */
const unixSeconds = z.number().int().positive().max(4_102_444_800);

/** Tempo's search parameters by their own names; times are unix seconds. */
const searchInput = {
  /** TraceQL; every span when left out. */
  q: z.string().min(1).max(STAFF_ACCESS_TRACE_LIMITS.maxQueryLength).optional(),
  /** Start of the window; an hour before `end` when left out. */
  start: unixSeconds.optional(),
  /** End of the window, at most 24 hours after `start`; now when left out. */
  end: unixSeconds.optional(),
  /** The most traces searched. */
  limit: z.number().int().min(1).max(STAFF_ACCESS_TRACE_LIMITS.maxTraces).optional(),
  /** The most matching spans answered of each trace. */
  spss: z.number().int().min(1).max(STAFF_ACCESS_TRACE_LIMITS.maxSpansPerTrace).optional(),
  /** One trace's spans instead of a search. */
  traceId: z
    .string()
    .regex(/^[0-9a-f]{1,32}$/i)
    .optional(),
  cursor: pageInput.cursor,
};

const spanDefinition = z
  .object({
    traceId: z.string(),
    spanId: z.string(),
    parentId: z.string().nullable(),
    service: z.string().nullable(),
    source: z.enum(["browser", "server"]),
    /** False for a browser span: the page wrote it, so nothing in it was checked by a server. */
    isVerified: z.boolean(),
    route: z.string().nullable(),
    /** A route pattern or a known operation; anything else is withheld. */
    spanName: z.string().nullable(),
    startedAt: isoTime,
    durationMs: z.number().nonnegative(),
    status: z.enum(["ok", "error", "unset"]).nullable(),
    /** A handled error's code or an error class. */
    errorType: z.string().nullable(),
    httpStatus: z.number().int().nullable(),
    navigationType: z.string().nullable(),
    bootOutcome: z.string().nullable(),
    projectId: z.string().nullable(),
    organizationId: z.string().nullable(),
  })
  .strict();

/** How far the answer can be trusted to be everything that happened. */
const coverageDefinition = z
  .object({
    /** The window read; null when a trace was read by id alone. */
    from: isoTime.nullable(),
    until: isoTime.nullable(),
    retentionHours: z.number().int(),
    /**
     * `expired`: the whole window is older than the retention, so empty does not mean no traces.
     * `partly_expired`: its start is. `unknown`: a trace id found nothing, absent or expired.
     */
    state: z.enum(["covered", "partly_expired", "expired", "unknown"]),
    /** Tempo reached a cap, or a span of the answer could not be read. */
    capped: z.boolean(),
    /** Spans left out because they could not be read. */
    unreadableSpans: z.number().int(),
  })
  .strict();

const spanPage = staffAccessPageSchema(spanDefinition).extend({ coverage: coverageDefinition });

export const STAFF_ACCESS_TRACE_FUNCTIONS = {
  "org.traces": entry({
    title: "The organization's server and browser spans, by TraceQL or trace id",
    scope: "org",
    answers:
      "Which requests, jobs and page loads of this organization were slow or failed. Traces are kept 72 hours and sampled; a span that names no organization or project is not answered.",
    input: z
      .object({
        ...searchInput,
        /** One of the organization's projects; every project when left out. */
        projectId: z.string().min(1).max(100).optional(),
      })
      .strict(),
    output: spanPage,
  }),
  "platform.traces": entry({
    title: "The platform's own spans, trace metrics and tag names, by TraceQL",
    scope: "platform",
    answers:
      "Where the platform itself is slow or failing, across organizations. Traces are kept 72 hours and sampled. A metrics query covers at most 6 hours.",
    input: z
      .object({
        ...searchInput,
        /** `metrics` runs `q` as a TraceQL metrics query; `tags` lists field names. */
        read: z.enum(["spans", "metrics", "tags"]).optional(),
        /** Seconds between the points of a metrics query. */
        step: z
          .number()
          .int()
          .min(STAFF_ACCESS_TRACE_LIMITS.minStepSeconds)
          .max(STAFF_ACCESS_TRACE_LIMITS.maxMetricsWindowSeconds)
          .optional(),
      })
      .strict(),
    output: spanPage.extend({
      series: staffAccessPageSchema(
        z
          .object({
            labels: z.record(z.string(), z.string().nullable()),
            times: z.array(isoTime),
            values: z.array(z.number()),
          })
          .strict(),
      ).nullable(),
      tags: z
        .object({ known: z.array(z.string()), withheldCount: z.number().int() })
        .strict()
        .nullable(),
    }),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;

/** Said by the leftover and repeat functions. See ADR-217 §9. */
const COUNTED =
  "Counted are the trace module's own tables and the traces' events; rows other modules hold, " +
  "such as evaluations and logs, are not. ";

const organizationLeftoversDefinition = z
  .object({
    organizationId: z.string(),
    /** Traces of finished erasure requests looked at, 5,000 at most. */
    checkedTraces: z.number().int(),
    tracesLeft: z.number().int(),
    rowsLeft: z.number().int(),
    /** False when the organization has more erased traces than one answer checks. */
    isComplete: z.boolean(),
  })
  .strict();

const projectLeftoversDefinition = z
  .object({ projectId: z.string(), traces: z.number().int(), rows: z.number().int() })
  .strict();

const repeatedRequestDefinition = z
  .object({
    /** The finished request that deleted these traces. */
    requestId: z.string(),
    /** The traces a repeat erases again. */
    traces: z.number().int(),
    /** The request filed to repeat it; null when the call only counted. */
    repeatedAs: z.string().nullable(),
  })
  .strict();

/** The most failed requests one answer names per organization, oldest first. */
export const STAFF_ACCESS_FAILED_ERASURES_LISTED = 20;

const failedRequestDefinition = z
  .object({
    requestId: z.string(),
    requestedAt: isoTime,
    /** When a module, or the marking of the traces, last gave up. */
    failedAt: isoTime.nullable(),
    /** How often it was retried before. */
    retries: z.number().int(),
    traces: z.number().int(),
    erasedTraces: z.number().int(),
    projects: z.array(
      z
        .object({
          projectId: z.string(),
          /** Parts of the project's traces some module could not erase. */
          failedChunks: z.number().int(),
          failedModules: z.array(z.string()),
          /** True when the traces were not all marked for erasure yet. */
          isMarkingStopped: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

const organizationFailuresDefinition = z
  .object({
    organizationId: z.string(),
    /** Every request that reads failed, also those left out of `requests`. */
    failedRequests: z.number().int(),
    requests: z.array(failedRequestDefinition).max(STAFF_ACCESS_FAILED_ERASURES_LISTED),
  })
  .strict();

export const STAFF_ACCESS_ERASURE_FUNCTIONS = {
  "platform.failed_erasures": entry({
    title: "Organizations whose GDPR erasure requests failed and wait for a retry",
    scope: "platform",
    answers:
      "Which erasure requests read Failed, with the projects, the modules that could not erase " +
      `and how many parts, and how often each was retried. The oldest ${STAFF_ACCESS_FAILED_ERASURES_LISTED} ` +
      "per organization are named, and all are counted. No trace ID, person or error text. " +
      SCAN_PAGES,
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(organizationFailuresDefinition),
  }),
  "traces.retry_erasure": entry({
    title: "Retry an organization's failed GDPR erasure request (deletes data)",
    scope: "org",
    writes: true,
    answers:
      "Does what Retry does on the Data deletion page: the modules that failed erase the failed " +
      "parts again, and the request's record shows the retry. Answers how many parts are retried, " +
      "zero when the request is not failed. platform.failed_erasures names the requests.",
    input: z.object({ requestId: z.string().min(1).max(200) }).strict(),
    output: z.object({ requestId: z.string(), retriedParts: z.number().int() }).strict(),
  }),
  "platform.erasure_leftovers": entry({
    title: "Organizations whose finished GDPR erasure requests left rows behind",
    scope: "platform",
    answers:
      "Which organizations still hold rows of traces deleted forever, on whichever ClickHouse " +
      "server each project is stored. " +
      COUNTED +
      SCAN_PAGES,
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(organizationLeftoversDefinition),
  }),
  "traces.repeat_erasures": entry({
    title: "Erase again what an organization's finished GDPR requests left behind (deletes data)",
    scope: "org",
    writes: true,
    answers:
      "Finds traces of finished erasure requests that still have rows. Without start it only " +
      "counts them. With start it files a new erasure request per finished one, for those traces " +
      "only: every module erases its rows again, the request shows in the organization's Data " +
      "deletion history, and one email, not sent again if it fails, tells the person who filed the " +
      "first one when it is done. " +
      COUNTED +
      "Requests still erasing or failed are left out. Read on while nextCursor is set.",
    input: z
      .object({
        /** One project of the organization; every project when left out. */
        projectId: z.string().min(1).max(200).optional(),
        /** Files the erasures again; left out or false only counts. */
        start: z.boolean().optional(),
        /** Also traces with no counted row, for rows another module may still hold. */
        everyTrace: z.boolean().optional(),
        /** The previous answer's nextCursor. It carries a trace ID, which has no length limit. */
        cursor: z.string().min(1).optional(),
      })
      .strict(),
    output: z
      .object({
        checkedTraces: z.number().int(),
        projects: staffAccessPageSchema(projectLeftoversDefinition),
        requests: staffAccessPageSchema(repeatedRequestDefinition),
        /** Set while the organization has erased traces this call did not reach. */
        nextCursor: z.string().nullable(),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
