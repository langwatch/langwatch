/**
 * The erasure ops functions (ADR-202, ADR-217 §9): what finished GDPR erasure requests left
 * behind, and the write that files them again. Ids and counts only, never a person or trace text.
 * Spec: modules/staff-access/specs/staff-access-functions-erasures.feature
 */
import { z } from "zod";

import {
  entry,
  pageInput,
  SCAN_PAGES,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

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

export const STAFF_ACCESS_ERASURE_FUNCTIONS = {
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
