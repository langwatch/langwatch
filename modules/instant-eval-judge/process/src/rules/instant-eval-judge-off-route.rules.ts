/**
 * A judge call taken off its route, for the hosted classifier alone to answer.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 */
import type { InstantEvalClassification } from "@langwatch/instant-eval-judge-contract";

/** A call the hosted classifier alone may answer, with the route it came with taken off. */
export type InstantEvalOffRouteCall = Omit<InstantEvalClassification, "route"> &
  Readonly<{ route?: undefined; isClassifierOnly: true; isRouteDropped: boolean }>;

/** A classify as it is sent: on its own route or the install's, or off every route. */
export type InstantEvalSentCall = InstantEvalClassification | InstantEvalOffRouteCall;

export function instantEvalOffRoute({
  route,
  ...call
}: InstantEvalClassification): InstantEvalOffRouteCall {
  return { ...call, isClassifierOnly: true, isRouteDropped: route !== undefined };
}
