/**
 * The words for a widget that failed on a resource limit (time, memory or data read). A heavy
 * query is not a broken one, so the card says so, says which limit, and gives the step that helps;
 * every other failure keeps the error registry's own message.
 */

import { timeRangeRequiredViolationsOf } from "@langwatch/analytics-contract";
import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";

/** Who reads the card, which decides whether the limit is theirs to fix. */
export type WidgetLimitAudience =
  | { readonly kind: "built_in" }
  | {
      readonly kind: "editable";
      /** Absent, with `onEditCode`, when the reader cannot edit the board. */
      readonly onEditWithLangy?: (() => void) | undefined;
      readonly onEditCode?: (() => void) | undefined;
      /** True while a board write runs, so the edit actions wait for it. */
      readonly editsDisabled?: boolean;
    };

export interface WidgetLimitWords {
  readonly message: string;
  /** Extra line for a reader who cannot change the query. */
  readonly note?: string;
  /** Shown in place of `message` on the smallest cards, where the full words do not fit. */
  readonly shortMessage?: string;
  /** Shown in place of `note` on the smallest cards. */
  readonly shortNote?: string;
}

const NOTHING_BROKEN = "Nothing is broken.";

/** What happened, per limit; the editor preview prints it too. */
const REASON: Readonly<Record<string, string>> = {
  query_timeout: "This widget took longer than LangWatch allows.",
  query_memory_exceeded: "This widget needed more memory than LangWatch allows.",
  query_scan_limit_exceeded: "This widget had to read more data than LangWatch allows.",
};

const SHORT_MESSAGE: Readonly<Record<string, string>> = {
  query_timeout: "Took too long.",
  query_memory_exceeded: "Hit the memory limit.",
  query_scan_limit_exceeded: "Read too much data.",
};

// A reader who cannot change the query can still pick the board's period. On memory it is only a
// try: floored views need less over a shorter period, an unfloored one reads its whole history
// (analytics ADR-006).
const READER_STEP: Readonly<Record<string, string>> = {
  query_timeout: "Pick a shorter time range.",
  query_memory_exceeded: "A shorter time range may help.",
  query_scan_limit_exceeded: "Pick a shorter time range.",
};

// View-neutral: the server's hint, when it sends one, carries the advice for the view it read.
const EDITOR_STEP: Readonly<Record<string, string>> = {
  query_timeout: "Pick a shorter time range or add a filter.",
  query_memory_exceeded: "Pick a shorter time range, add a filter, or read fewer columns.",
  query_scan_limit_exceeded: "Pick a shorter time range or add a filter.",
};

/** The step for an editor when the server sends no hint; none when a time range cannot help. */
const editorStepFor = ({
  code,
  ignoresTimeRange,
}: {
  code: string;
  ignoresTimeRange: boolean | undefined;
}) => (ignoresTimeRange ? undefined : EDITOR_STEP[code]);

const limitMessage = ({ code, step }: { code: string; step: string | undefined }) =>
  [NOTHING_BROKEN, REASON[code], step].filter(Boolean).join(" ");

/** Whether the card's reader can change the query, so the server's hint is theirs to act on. */
function canEditQuery(audience: WidgetLimitAudience | undefined): boolean {
  return (
    audience?.kind === "editable" &&
    (audience.onEditWithLangy !== undefined || audience.onEditCode !== undefined)
  );
}

/**
 * The server's own next step for a refusal: a limit refusal's hint, or the rewrite a
 * `TIME_RANGE_REQUIRED` violation names. Read from the handled error's `meta`.
 */
export function widgetServerHint({
  meta,
}: {
  meta: Readonly<Record<string, unknown>>;
}): string | undefined {
  if (typeof meta.hint === "string") return meta.hint;
  return timeRangeRequiredViolationsOf(meta).find(({ hint }) => hint !== undefined)?.hint;
}

/**
 * Whether the server says no time range shortens the read it stopped. Never worked out from the
 * reads: only the server knows which database stopped a statement that reads two.
 */
export function refusalIgnoresTimeRange({
  meta,
}: {
  meta: Readonly<Record<string, unknown>>;
}): boolean {
  return meta.ignoresTimeRange === true;
}

/** A card that failed on anything but a limit: the hint to an editor, else the message. */
export function widgetFailedMessage({
  error,
  audience,
}: {
  error: ChartQueryError;
  audience: WidgetLimitAudience | undefined;
}): string {
  return canEditQuery(audience) && error.hint ? error.hint : error.message;
}

/** Whether `code` is one of the resource limits that have their own words. */
export function isWidgetLimitFailure(code: string): boolean {
  return Object.hasOwn(REASON, code);
}

/**
 * The limit wording for `code`, or null when the failure keeps its existing message. With no
 * audience the card is read as a built-in one: the reader is not assumed able to edit.
 */
export function widgetLimitWords({
  code,
  audience,
  hint,
  ignoresTimeRange,
}: {
  code: string;
  audience: WidgetLimitAudience | undefined;
  /** The server's hint for this refusal; an editor reads it in place of the generic step. */
  hint?: string | undefined;
  /** True when no time range helps, so nobody is told to pick a shorter one. */
  ignoresTimeRange?: boolean | undefined;
}): WidgetLimitWords | null {
  if (!isWidgetLimitFailure(code)) return null;
  const readerMessage = limitMessage({
    code,
    step: ignoresTimeRange ? undefined : READER_STEP[code],
  });
  if (!audience || audience.kind === "built_in") return { message: readerMessage };
  const shortMessage = SHORT_MESSAGE[code] as string;
  const editorStep = hint ?? editorStepFor({ code, ignoresTimeRange });
  return canEditQuery(audience)
    ? { message: limitMessage({ code, step: editorStep }), shortMessage }
    : {
        message: readerMessage,
        note: "Ask someone who can edit this dashboard to change the query.",
        shortMessage,
        shortNote: "Ask someone to edit it.",
      };
}

/**
 * A failure as the editor preview prints it: a limit's reason, then the server's hint or the
 * editor's remedy; any other failure with a hint, the hint; the rest unchanged.
 */
export function editorLimitError(error: ChartQueryError): ChartQueryError {
  const reason = isWidgetLimitFailure(error.code) ? REASON[error.code] : undefined;
  if (!reason) return error.hint ? { ...error, message: error.hint } : error;
  const { code, hint, ignoresTimeRange } = error;
  const step = hint ?? editorStepFor({ code, ignoresTimeRange });
  return {
    ...error,
    title: "Couldn't load",
    message: [reason, step].filter(Boolean).join(" "),
  };
}
