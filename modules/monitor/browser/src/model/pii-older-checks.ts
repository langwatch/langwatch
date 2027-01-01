/** PII detection from before its price: without a payer the simple check goes on running it. */
import type { MonitorPiiCheckTerms, MonitorWithEvaluator } from "@langwatch/monitor-contract";

/** What a read of an evaluation says of its age; nothing where it runs no PII detection. */
export type PiiCheckAge = Pick<MonitorWithEvaluator, "ranPiiBeforePrice">;

/** Whether an evaluation detected PII before that had a price, as the server dates it. */
export function isOlderThanPiiPrice(check: PiiCheckAge | undefined): boolean {
  return check?.ranPiiBeforePrice === true;
}

/** Whether older checks run the simple check here: not on a server that needs a licence. */
export function runsOlderPiiChecks({ kind }: Pick<MonitorPiiCheckTerms, "kind">): boolean {
  return kind !== "licensed";
}
