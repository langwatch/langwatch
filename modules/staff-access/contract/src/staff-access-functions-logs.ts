/**
 * The log ops functions (ADR-202, amendment 2026-12-24): how often the platform's own code logged
 * a message of a closed list, over time and by listed fields. Never a line, never its text.
 * Spec: modules/staff-access/specs/staff-access-functions-logs.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  rangeInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";
import {
  STAFF_ACCESS_LOG_LEVELS,
  STAFF_ACCESS_LOG_MESSAGES,
  STAFF_ACCESS_LOG_SERVICES,
  staffAccessLogMessageOf,
  type StaffAccessLogMessageId,
} from "./staff-access-log-messages.ts";

export const STAFF_ACCESS_LOG_LIMITS = {
  maxRangeSeconds: 7 * 24 * 60 * 60,
  /** How long log lines are kept. */
  maxAgeSeconds: 90 * 24 * 60 * 60,
  steps: [300, 3_600, 86_400],
  defaultStepSeconds: 3_600,
  maxBuckets: 1_000,
  maxGroupBy: 3,
  /** The most groups of one answer; the log reader itself answers every group or refuses. */
  maxGroups: 500,
  defaultGroups: 20,
  /** The projects one org.logs read covers. */
  maxProjects: 100,
  maxReadsPerSession: 1,
  maxReadsPerProcess: 2,
  /** Past the log reader's own 30 s, so its answer arrives. */
  timeoutMs: 35_000,
  maxBytes: 8 * 1024 * 1024,
} as const;

const limits = STAFF_ACCESS_LOG_LIMITS;

const SHARED_FIELDS = ["tenant", "service", "level"] as const;
type LogField =
  | (typeof SHARED_FIELDS)[number]
  | (typeof STAFF_ACCESS_LOG_MESSAGES)[StaffAccessLogMessageId]["fields"][number];

const messageIds = Object.keys(STAFF_ACCESS_LOG_MESSAGES) as [
  StaffAccessLogMessageId,
  ...StaffAccessLogMessageId[],
];
/** The messages whose records name a project. */
export const STAFF_ACCESS_PROJECT_LOG_MESSAGE_IDS = messageIds.filter(
  (id) => STAFF_ACCESS_LOG_MESSAGES[id].hasProject,
) as [StaffAccessLogMessageId, ...StaffAccessLogMessageId[]];

const logField = z.enum([
  ...SHARED_FIELDS,
  ...new Set(messageIds.flatMap((id) => STAFF_ACCESS_LOG_MESSAGES[id].fields)),
] as [LogField, ...LogField[]]);
export type StaffAccessLogField = z.infer<typeof logField>;

/** The fields a message can be grouped by, in the order an answer names them. */
export function staffAccessLogFieldsOf(id: StaffAccessLogMessageId): readonly string[] {
  return [...SHARED_FIELDS, ...staffAccessLogMessageOf(id).fields];
}

const logInput = {
  service: z.enum(STAFF_ACCESS_LOG_SERVICES).optional(),
  level: z.enum(STAFF_ACCESS_LOG_LEVELS).optional(),
  /** At most 7 days before `until`, which is now when left out; at most 90 days ago. */
  ...rangeInput,
  /** The length of a bucket: 300, 3600 (when left out) or 86400. Buckets start on UTC time. */
  stepSeconds: z.literal(limits.steps).optional(),
  /** Fields of the message, or tenant, service and level; tenant when left out. */
  groupBy: z.array(logField).min(1).max(limits.maxGroupBy).optional(),
  /**
   * The most groups to answer, 20 when left out. There is no next page, as counts can grow
   * between two reads: a truncated answer is asked again with a higher limit.
   */
  limit: z.number().int().min(1).max(limits.maxGroups).optional(),
};

type LogChoice = Readonly<{
  log: StaffAccessLogMessageId;
  service?: (typeof STAFF_ACCESS_LOG_SERVICES)[number] | undefined;
  groupBy?: readonly string[] | undefined;
}>;

const hasOwnFields = ({ log, groupBy = [] }: LogChoice): boolean => {
  const own = staffAccessLogFieldsOf(log);
  return new Set(groupBy).size === groupBy.length && groupBy.every((name) => own.includes(name));
};
const isWrittenBy = ({ log, service }: LogChoice): boolean =>
  service === undefined || staffAccessLogMessageOf(log).services.includes(service);

const FIELDS_ISSUE = {
  message: "groupBy names each field once, and only fields of this message",
  path: ["groupBy"],
};
const SERVICE_ISSUE = { message: "that service does not write this message", path: ["service"] };

const logOutput = z
  .object({
    log: z.enum(messageIds),
    /** The buckets read: `since` and `until` widened to whole buckets. */
    from: isoTime,
    until: isoTime,
    stepSeconds: z.number().int(),
    /** Records counted in every group, also those past the limit. */
    records: z.number().int(),
    /** Most records first; nextCursor is always null. */
    groups: staffAccessPageSchema(
      z
        .object({
          /**
           * A value per groupBy field: "unset" when the record has none, "other" when it is not
           * an id or a code; a tenant that no longer exists is "unknown".
           */
          by: z.partialRecord(logField, z.string()),
          records: z.number().int(),
          firstBucketAt: isoTime,
          lastBucketAt: isoTime,
          /** The start of each bucket that holds a record, and how many it holds. */
          times: z.array(isoTime),
          counts: z.array(z.number().int()),
        })
        .strict(),
    ),
  })
  .strict();

const listOf = (ids: readonly StaffAccessLogMessageId[]): string =>
  ids.map((id) => `${id} (${STAFF_ACCESS_LOG_MESSAGES[id].meaning})`).join("; ");

export const STAFF_ACCESS_LOG_FUNCTIONS = {
  "platform.logs": entry({
    title: "How often the platform logged one of its own listed messages, over time and by field",
    scope: "platform",
    answers:
      "When a message was logged, how often and for which project, over at most 7 days of the " +
      "last 90. Counts and ids only; no line, error text or customer content. When truncated, " +
      "ask again with a higher limit, up to 500. Messages: " +
      `${listOf(messageIds)}.`,
    input: z
      .object({ log: z.enum(messageIds), ...logInput })
      .strict()
      .refine(hasOwnFields, FIELDS_ISSUE)
      .refine(isWrittenBy, SERVICE_ISSUE),
    output: logOutput,
  }),
  "org.logs": entry({
    title: "How often the platform logged one of its own listed messages for the organization",
    scope: "org",
    answers:
      "When a message was logged for the organization's projects and how often, over at most 7 " +
      "days of the last 90. Only messages that name a project: " +
      `${STAFF_ACCESS_PROJECT_LOG_MESSAGE_IDS.join(", ")}. platform.logs says what each means.`,
    input: z
      .object({
        log: z.enum(STAFF_ACCESS_PROJECT_LOG_MESSAGE_IDS),
        /** One of the organization's projects; every one when left out. */
        projectId: z.string().min(1).max(200).optional(),
        ...logInput,
      })
      .strict()
      .refine(hasOwnFields, FIELDS_ISSUE)
      .refine(isWrittenBy, SERVICE_ISSUE),
    output: logOutput,
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
