import { isRetiredEvaluatorType } from "@langwatch/evaluator-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";

type Moved = Pick<EvaluatorVersionRecord, "version" | "config" | "authorKind">;

/**
 * The retired type the upgrade moved a version from (ADR-286): the newest retired version that a
 * system version follows, up to the version asked about. None for a judge a person wrote.
 */
export function retiredTypesMovedFrom({
  versions,
  upTo,
}: {
  versions: readonly Moved[];
  /** The version a run reads; null reads the latest. */
  upTo: number | null;
}): string[] {
  const newestFirst = versions
    .filter(({ version }) => upTo === null || version <= upTo)
    .toSorted((a, b) => b.version - a.version);
  const moves = newestFirst.flatMap(({ authorKind }, at) => {
    const type = newestFirst[at + 1]?.config["evaluatorType"];
    const isMove = authorKind === "system" && typeof type === "string";
    return isMove && isRetiredEvaluatorType(type) ? [type] : [];
  });
  return moves.slice(0, 1);
}
