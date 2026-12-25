/**
 * The answers from an earlier visit a widget draws while the same queries run again: which are
 * still unconfirmed, and what the card says about them. Pure.
 */

import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";
import { Temporal, type Instant } from "@langwatch/time";

import { isFinalFailure, type WidgetFace } from "./widget-completeness.ts";

/** One earlier answer on the card, until its query answers again. */
export interface EarlierAnswer {
  /** When it landed, in epoch milliseconds. */
  readonly answeredAt: number;
  /** Failures of the query since the card drew it. */
  readonly attempts: number;
  /** The frame has stopped retrying the query. */
  readonly hasFailed: boolean;
}

/** The earlier answers on a card, by the query and parameters that asked. */
export type EarlierAnswers = Readonly<Record<string, EarlierAnswer>>;

/** The answers without the one `asked` names: its query answered, or its reader was refused. */
export function withoutEarlier({
  earlier,
  asked,
}: {
  earlier: EarlierAnswers;
  asked: string;
}): EarlierAnswers {
  if (!(asked in earlier)) return earlier;
  const { [asked]: _confirmed, ...rest } = earlier;
  return rest;
}

/** A failed run keeps the earlier answer on the card, unless the server refused the reader. */
export function recordEarlierFailure({
  earlier,
  asked,
  error,
}: {
  earlier: EarlierAnswers;
  asked: string;
  error: ChartQueryError;
}): EarlierAnswers {
  const answer = earlier[asked];
  if (!answer) return earlier;
  if (error.refused) return withoutEarlier({ earlier, asked });
  const attempts = answer.attempts + 1;
  return {
    ...earlier,
    [asked]: { ...answer, attempts, hasFailed: isFinalFailure({ error, attempts }) },
  };
}

/** What `CachedView` takes: whether the card is current, and if not, since when and why. */
export interface WidgetFreshness {
  readonly asOf: Instant | null;
  readonly confirmed: boolean;
  readonly failed: boolean;
}

const CURRENT: WidgetFreshness = { asOf: null, confirmed: true, failed: false };

/** The oldest unconfirmed answer dates the card; a face that shows none of the data has no date. */
export function widgetFreshness({
  earlier,
  face,
  isRestoring,
}: {
  earlier: EarlierAnswers;
  face: WidgetFace["kind"];
  /** An earlier answer is kept, and the frame has not started far enough to draw it. */
  isRestoring: boolean;
}): WidgetFreshness {
  if (isRestoring) return { asOf: null, confirmed: false, failed: false };
  const answers = Object.values(earlier);
  if (answers.length === 0 || face === "failed" || face === "no_access") return CURRENT;
  const oldest = Math.min(...answers.map(({ answeredAt }) => answeredAt));
  return {
    asOf: Temporal.Instant.fromEpochMilliseconds(oldest),
    confirmed: false,
    failed: answers.every(({ hasFailed }) => hasFailed),
  };
}
