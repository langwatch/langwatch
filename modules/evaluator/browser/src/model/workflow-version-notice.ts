import type { EvaluatorWithFields } from "@langwatch/evaluator-contract";

/** What the editor says about the workflow version a workflow evaluator runs. */
export type WorkflowVersionNotice =
  | { kind: "none" }
  | { kind: "newer"; runs: string; published: string; publishedId: string }
  | { kind: "other"; runs: string; published: string; publishedId: string }
  | { kind: "unpinned"; published: string; publishedId: string };

/**
 * A publish never moves a workflow evaluator: the editor says when the workflow publishes a
 * version other than the one the evaluator runs, or when the evaluator follows the published one.
 */
export function workflowVersionNoticeOf(
  evaluator:
    | Pick<EvaluatorWithFields, "type" | "workflowVersion" | "publishedWorkflowVersion">
    | null
    | undefined,
): WorkflowVersionNotice {
  if (evaluator?.type !== "workflow") return { kind: "none" };
  const published = evaluator.publishedWorkflowVersion;
  if (!published) return { kind: "none" };
  const runs = evaluator.workflowVersion;
  if (!runs) return { kind: "unpinned", published: published.version, publishedId: published.id };
  if (runs.id === published.id) return { kind: "none" };
  return {
    kind: Number(published.version) > Number(runs.version) ? "newer" : "other",
    runs: runs.version,
    published: published.version,
    publishedId: published.id,
  };
}

/** The words the editor shows for a notice, and the label of its update button. */
export function workflowVersionNoticeCopy(
  notice: Exclude<WorkflowVersionNotice, { kind: "none" }>,
): { title: string; description: string; action: string } {
  if (notice.kind === "unpinned") {
    return {
      title: "This evaluator follows the published workflow",
      description: `It runs whichever workflow version is published, so the next publish changes it. Pin it to version ${notice.published} to keep it there.`,
      action: `Pin version ${notice.published}`,
    };
  }
  const keeps = `Online evaluations keep running version ${notice.runs} until you update the evaluator.`;
  return notice.kind === "newer"
    ? {
        title: "A newer workflow version is available",
        description: `This evaluator runs workflow version ${notice.runs}. Version ${notice.published} is published. ${keeps}`,
        action: `Use version ${notice.published}`,
      }
    : {
        title: "The workflow publishes another version",
        description: `This evaluator runs workflow version ${notice.runs}, and the workflow publishes version ${notice.published}. ${keeps}`,
        action: `Use version ${notice.published}`,
      };
}
