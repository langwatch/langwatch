import type { EvaluatorWithFields } from "@langwatch/evaluator-contract";

/** How the published workflow version relates to the one a pinned evaluator stays on. */
export type WorkflowVersionUpdate = "none" | "newer" | "other";

/** What the editor says about the workflow version a workflow evaluator uses. */
export type WorkflowVersionNotice =
  | { kind: "none" }
  | { kind: "following"; published: string; publishedId: string }
  | {
      kind: "pinned";
      pinned: string;
      /** Null once the workflow publishes nothing: the pin stays and can still be dropped. */
      published: string | null;
      publishedId: string | null;
      update: WorkflowVersionUpdate;
    };

/**
 * A workflow evaluator follows the latest published workflow version unless it is pinned to one
 * (ADR-267). The editor offers the pin, and says when a pinned evaluator misses the published one.
 */
export function workflowVersionNoticeOf(
  evaluator:
    | Pick<EvaluatorWithFields, "type" | "workflowVersion" | "publishedWorkflowVersion">
    | null
    | undefined,
): WorkflowVersionNotice {
  if (evaluator?.type !== "workflow") return { kind: "none" };
  const published = evaluator.publishedWorkflowVersion ?? null;
  const pinned = evaluator.workflowVersion;
  if (pinned) {
    return {
      kind: "pinned",
      pinned: pinned.version,
      published: published?.version ?? null,
      publishedId: published?.id ?? null,
      update: published ? updateOf({ pinned, published }) : "none",
    };
  }
  if (!published) return { kind: "none" };
  return { kind: "following", published: published.version, publishedId: published.id };
}

function updateOf({
  pinned,
  published,
}: {
  pinned: { id: string; version: string };
  published: { id: string; version: string };
}): WorkflowVersionUpdate {
  if (pinned.id === published.id) return "none";
  return Number(published.version) > Number(pinned.version) ? "newer" : "other";
}

/** The words the editor shows: the pin checkbox, its helper line and the update alert. */
export interface WorkflowVersionNoticeCopy {
  pin: string;
  helper: string;
  alert: { title: string; description: string; action: string } | null;
}

export function workflowVersionNoticeCopy(
  notice: Exclude<WorkflowVersionNotice, { kind: "none" }>,
): WorkflowVersionNoticeCopy {
  if (notice.kind === "following") {
    return {
      pin: `Stay on version ${notice.published}`,
      helper: "Uses the latest published version. Publishing a new version changes it.",
      alert: null,
    };
  }
  const pin = `Stay on version ${notice.pinned}`;
  const helper = "Publishing a new version does not change it.";
  if (notice.update === "none" || notice.published === null) return { pin, helper, alert: null };
  return {
    pin,
    helper,
    alert: {
      title:
        notice.update === "newer"
          ? "A newer workflow version is available"
          : "The workflow publishes another version",
      description: `This evaluator uses workflow version ${notice.pinned}. Version ${notice.published} is published. Online evaluations keep using version ${notice.pinned} until you update it.`,
      action: `Use version ${notice.published}`,
    },
  };
}
