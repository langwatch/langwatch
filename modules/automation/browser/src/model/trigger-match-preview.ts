/**
 * The match preview's pure half: the traces list filter that names the matched ids, and the
 * matches the message preview is built from, holding only text the reader may see.
 * Spec: modules/automation/specs/trigger-match-preview.feature
 */
import type { NotificationCadence } from "@langwatch/automation-contract";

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
/** Characters one side of the preview message may hold in all: an email preview is a GET. */
const MESSAGE_TEXT_BUDGET = 500;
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
  max: number;
}): string {
  if (input.isHidden) return HIDDEN_TEXT;
  return clippedText({ text: input.text ?? "", max: input.max });
}

/** What the message is built from: one match for a message per match, every listed one grouped. */
export function messageMatchesOf({
  traces,
  cadence,
}: {
  traces: readonly MatchedTrace[];
  cadence: NotificationCadence;
}): MessageMatch[] {
  const sent = cadence === "immediate" ? traces.slice(0, 1) : traces;
  const max = Math.floor(MESSAGE_TEXT_BUDGET / Math.max(sent.length, 1));
  return sent.map((trace) => ({
    traceId: trace.traceId,
    input: messageTextOf({ text: trace.input, isHidden: trace.inputRedacted === true, max }),
    output: messageTextOf({ text: trace.output, isHidden: trace.outputRedacted === true, max }),
  }));
}

/** Whether the sent message holds text this reader cannot see here. */
export function hidesText(traces: readonly MatchedTrace[]): boolean {
  return traces.some((trace) => trace.inputRedacted === true || trace.outputRedacted === true);
}
