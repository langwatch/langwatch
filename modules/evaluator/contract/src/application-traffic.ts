/**
 * The default scope of a new online evaluation: the live application's own traffic, without
 * simulations, experiments or other test runs. Shared by the editor and the templates.
 * @see modules/monitor/specs/online-evaluation-application-traffic.feature
 */
import { DEFAULT_TRACE_ORIGIN } from "@langwatch/trace-contract";

/** What one judged item is: a row of the `traces` view or of the `conversations` view. */
export type ApplicationTrafficItem = "trace" | "conversation";

/** The trace attribute an origin is stamped on; missing or empty until it resolves. */
export const TRACE_ORIGIN_ATTRIBUTE = "langwatch.origin";

/** The origins that count as the application: none yet, or `application`. */
export const APPLICATION_ORIGINS: readonly string[] = ["", DEFAULT_TRACE_ORIGIN];

const ORIGIN_EXPRESSIONS: Readonly<Record<ApplicationTrafficItem, string>> = {
  trace: `Attributes['${TRACE_ORIGIN_ATTRIBUTE}']`,
  conversation: "Origin",
};

/** The WHERE condition keeping application traffic; AND it with any other condition. */
export function applicationTrafficConditionOf(item: ApplicationTrafficItem): string {
  const origins = APPLICATION_ORIGINS.map((origin) => `'${origin}'`).join(", ");
  return `${ORIGIN_EXPRESSIONS[item]} IN (${origins})`;
}

/** How that condition reads after "Every trace", wherever a query is said in words. */
export const APPLICATION_TRAFFIC_WORDS = "from your live application, not tests or simulations";

/** Whether a written condition is that one, however it is spaced; without an item, for either. */
export function isApplicationTrafficCondition({
  condition,
  item,
}: {
  condition: string;
  item?: ApplicationTrafficItem;
}): boolean {
  const spaced = condition
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\( | \)/g, (paren) => paren.trim())
    .replace(/ ?, ?/g, ", ")
    .replace(/ in ?\(/i, " IN (");
  const items = item ? [item] : (["trace", "conversation"] as const);
  return items.some((one) => spaced === applicationTrafficConditionOf(one));
}
