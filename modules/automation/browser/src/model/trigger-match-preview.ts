/**
 * The match preview's pure half: the traces list filter that names the matched ids, and the
 * matches the message preview is built from, holding only text the reader may see.
 * Spec: modules/automation/specs/trigger-match-preview.feature
 */
import type {
  NotificationCadence,
  TriggerAction,
  TriggerTemplateDraft,
} from "@langwatch/automation-contract";
import {
  PRIVACY_SETTING_MARKER,
  REDACTED_MARKER,
  type TraceOutgoingMarker,
} from "@langwatch/trace-contract";

/** One matched trace as the traces list answers it, redacted for the reader. */
export type MatchedTrace = Readonly<{
  traceId: string;
  traceName?: string;
  timestamp: number;
  input?: string | null;
  output?: string | null;
  inputRedacted?: boolean | null;
  outputRedacted?: boolean | null;
  inputVisibleTo?: string | null;
  outputVisibleTo?: string | null;
}>;

export type MessageMatch = Readonly<{ traceId: string; input: string; output: string }>;

/** Characters a listed trace shows of each text. */
export const LISTED_TEXT_MAX = 200;
/** Characters one side of the preview message may hold in all, whatever its matches. */
const MESSAGE_TEXT_BUDGET = 2_000;
/** What stands in the message preview for text the reader may not see. */
export const HIDDEN_TEXT = "[hidden from you]";

/** An id the filter's quotes and wildcards would misread is left out, and counted as not shown. */
const PLAIN_ID = /^[^"*\\]+$/;

/** The traces list filter for exactly these ids; empty when none can be named. */
export function matchedTracesFilter(traceIds: readonly string[]): string {
  return traceIds
    .filter((id) => PLAIN_ID.test(id))
    .map((id) => `trace:"${id}"`)
    .join(" OR ");
}

const CUT_MARK = "...";

/** The text cut to `max` characters, ending in `...` when it was. */
export function clippedText({ text, max }: { text: string; max: number }): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  // A cut between the two halves of an emoji drops the half it leaves.
  return `${trimmed.slice(0, max - CUT_MARK.length).replace(/[\uD800-\uDBFF]$/, "")}${CUT_MARK}`;
}

function messageTextOf(input: {
  text: string | null | undefined;
  isHidden: boolean;
  marker: TraceOutgoingMarker | undefined;
  max: number;
}): string {
  if (input.marker && (input.isHidden || input.text)) return input.marker;
  if (input.isHidden) return HIDDEN_TEXT;
  return clippedText({ text: input.text ?? "", max: input.max });
}

/** What the channel shows for text the content setting hides, as the worker sends it. */
export function hiddenTextMarkerOf(action: TriggerAction): TraceOutgoingMarker {
  return action === "SEND_WEBHOOK" ? REDACTED_MARKER : PRIVACY_SETTING_MARKER;
}

/** The traces a message is built from: one for a message per match, every listed one grouped. */
function sentTracesOf(input: { traces: readonly MatchedTrace[]; cadence: NotificationCadence }): {
  sent: readonly MatchedTrace[];
  max: number;
} {
  const sent = input.cadence === "immediate" ? input.traces.slice(0, 1) : input.traces;
  return { sent, max: Math.floor(MESSAGE_TEXT_BUDGET / Math.max(sent.length, 1)) };
}

/**
 * Whether the preview cuts text the sent message holds in full: a webhook's body or a template of
 * the automation's own. The default email and Slack message shorten long text themselves.
 */
export function shortensMessageText({
  traces,
  cadence,
  action,
  templates,
}: {
  traces: readonly MatchedTrace[];
  cadence: NotificationCadence;
  action: TriggerAction;
  templates: TriggerTemplateDraft | undefined;
}): boolean {
  const template =
    action === "SEND_EMAIL" ? templates?.emailBodyTemplate : templates?.slackTemplate;
  if (action !== "SEND_WEBHOOK" && !template) return false;
  const { sent, max } = sentTracesOf({ traces, cadence });
  const isCut = (text: string | null | undefined) => (text ?? "").trim().length > max;
  return sent.some(
    (trace) =>
      (trace.inputRedacted !== true && isCut(trace.input)) ||
      (trace.outputRedacted !== true && isCut(trace.output)),
  );
}

/** What the message is built from, each side of it cut to the preview's budget. */
export function messageMatchesOf({
  traces,
  cadence,
  marker,
}: {
  traces: readonly MatchedTrace[];
  cadence: NotificationCadence;
  /** Stands for every text, when the content setting hides it from messages. */
  marker?: TraceOutgoingMarker | undefined;
}): MessageMatch[] {
  const { sent, max } = sentTracesOf({ traces, cadence });
  return sent.map((trace) => ({
    traceId: trace.traceId,
    input: messageTextOf({
      text: trace.input,
      isHidden: trace.inputRedacted === true,
      marker,
      max,
    }),
    output: messageTextOf({
      text: trace.output,
      isHidden: trace.outputRedacted === true,
      marker,
      max,
    }),
  }));
}

/** Whether the sent message holds text this reader cannot see here. */
export function hidesText(traces: readonly MatchedTrace[]): boolean {
  return traces.some((trace) => trace.inputRedacted === true || trace.outputRedacted === true);
}
