/**
 * The query issue a dependency problem is refused with, named in the words the editor shows.
 * Pure. ADR-249.
 */
import {
  MONITOR_DEPENDENCY_CHAIN_MAX,
  type MonitorDependencyCheck,
  type MonitorQueryIssue,
} from "@langwatch/monitor-contract";

export function monitorDependencyIssue({
  problem,
  nameOf,
}: {
  problem: Exclude<MonitorDependencyCheck, { kind: "savable" }>;
  /** The evaluation's name, or its id when the project holds none by it. */
  nameOf: (id: string) => string;
}): MonitorQueryIssue {
  if (problem.kind === "cycle") {
    return {
      field: "query",
      code: "query_dependency_cycle",
      message: `This would loop: ${nameOf(problem.through)} already runs after this evaluation. Remove the condition on its result.`,
    };
  }
  return {
    field: "query",
    code: "query_dependency_chain_too_deep",
    message: `Evaluations can run after one another at most ${MONITOR_DEPENDENCY_CHAIN_MAX} deep, and this would make a longer chain.`,
  };
}
