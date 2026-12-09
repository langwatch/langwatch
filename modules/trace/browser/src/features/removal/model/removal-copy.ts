/**
 * The words every remove dialog, toast and page shares, so the billing and member lines read the
 * same wherever a trace is removed. Spec: modules/trace/specs/trace-removal.feature.
 */

import { Temporal, toDate } from "@langwatch/time";

export const REMOVE_PERMISSION = "traces:delete";

export const BILLING_LINE_MANY =
  "These traces stay on your usage and invoice. They were billed when they arrived.";
export const BILLING_LINE_ONE =
  "This trace stays on your usage and invoice. It was billed when it arrived.";
export const BILLING_LINE_PAGE =
  "Deleted traces stay on your usage and invoice. They were billed when they arrived.";

/** What a GDPR deletion leaves, said on the page, on the record and in both of its downloads. */
export const KEPT_AFTER_DELETION_LINE =
  "If you set a budget per end user, the user ID stays in that budget: in its running total, in its alerts, and in the list of requests charged to it (request ID, model, token counts, amount and time). None of these holds trace content. A queued budget update can also hold the ID for up to 30 days, or until someone handles it if it failed for good.";
export const RECORD_KEEPS_LINE =
  "This record keeps the user ID, counts and times. It holds no trace content.";

export const MEMBER_REMOVE_LINE = "Only project admins can remove traces.";
export const MEMBER_RESTORE_LINE = "Only project admins can restore it.";

export const DATA_DELETION_PATH = "/settings/data-deletion";

export const GDPR_NOTE =
  "This files a GDPR erasure request. It is recorded in Data deletion with who asked and why. Use it only when a person asks to have their data erased. For everyday clean-up, archive instead.";
export const GDPR_WARNING =
  "This can't be undone. Erasing from storage can take a few hours to finish.";

export function billingLineFor({ count }: { count: number }): string {
  return count === 1 ? BILLING_LINE_ONE : BILLING_LINE_MANY;
}

/** "1 trace", "1,284 traces". */
export function tracesCount({ count }: { count: number }): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "trace" : "traces"}`;
}

const DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const DAY_TIME = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** "Mar 2, 2027". */
export function formatDay({ at }: { at: number }): string {
  return DAY.format(toDate(Temporal.Instant.fromEpochMilliseconds(at)));
}

/** "Dec 2, 2026, 13:05". */
export function formatDayTime({ at }: { at: number }): string {
  return DAY_TIME.format(toDate(Temporal.Instant.fromEpochMilliseconds(at)));
}

/** The short form the page shows for a request id: the last four characters, "DR-0042" style. */
export function requestLabel({ requestId }: { requestId: string }): string {
  return `DR-${requestId.slice(-4).toUpperCase()}`;
}

/** What the record says while a request is failed, beside its Retry button. */
export const FAILED_REQUEST_NOTE =
  "Erasing stopped after several failed tries. The traces marked so far stay hidden. Retry to finish it.";

export const RETRY_STARTED_TOAST = {
  title: "Retrying the erasure",
  description: "The status moves to Erasing and then Done.",
} as const;

export function dataDeletionHref({ requestId }: { requestId?: string | null } = {}): string {
  return requestId
    ? `${DATA_DELETION_PATH}?request=${encodeURIComponent(requestId)}`
    : DATA_DELETION_PATH;
}

export function archiveTitle({ count }: { count: number }): string {
  return count === 1 ? "Archive this trace?" : `Archive ${count.toLocaleString("en-US")} traces?`;
}

export function archiveConfirmLabel({ count }: { count: number }): string {
  return count === 1 ? "Archive" : `Archive ${count.toLocaleString("en-US")} traces`;
}

/** The archive dialog's body, with the erase date when it is known. */
export function archiveBody({ count, eraseAt }: { count: number; eraseAt: number | null }): string {
  const one = count === 1;
  const leaves = `${one ? "It leaves" : "They leave"} the traces table, analytics, exports, evaluations and dataset suggestions now.`;
  const pronoun = one ? "It is" : "They are";
  const erased =
    eraseAt !== null
      ? ` ${pronoun} erased on ${formatDay({ at: eraseAt })}, when the project's retention ends.`
      : ` ${pronoun} erased when the project's retention ends.`;
  return `${leaves}${erased} An admin can restore ${one ? "it" : "them"} until then.`;
}

export function archivedToast({ count, eraseAt }: { count: number; eraseAt: number | null }) {
  return {
    title: count === 1 ? "Trace archived" : `${count.toLocaleString("en-US")} traces archived`,
    description:
      eraseAt !== null
        ? `Erased on ${formatDay({ at: eraseAt })} with the rest of your data.`
        : "Erased with the rest of your data when the project's retention ends.",
  };
}

export function eraseTitle({ count }: { count: number }): string {
  return count === 1
    ? "Delete this trace forever (GDPR)?"
    : `Delete ${count.toLocaleString("en-US")} traces forever (GDPR)?`;
}

export function eraseLead({ count }: { count: number }): string {
  return count === 1
    ? "It disappears from every view and export now, then we erase its spans, inputs, outputs, evaluation results and annotations from storage."
    : "They disappear from every view and export now, then we erase them from storage.";
}

export function erasureFiledToast({ count }: { count: number }) {
  return {
    title: "Erasure request filed",
    description: `${count === 1 ? "The trace is" : "The traces are"} hidden everywhere now. Erasing finishes within a few hours.`,
  };
}

export const RESTORED_TOAST = {
  title: "Trace restored",
  description: "It is back in the table, analytics and exports.",
};

export function requestRecordedToast({ count }: { count: number }) {
  return {
    title: "Request recorded",
    description: `${tracesCount({ count })} ${count === 1 ? "is" : "are"} hidden now. We email you when erasing is done.`,
  };
}
