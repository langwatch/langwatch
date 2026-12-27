import type { EvaluatorType } from "@langwatch/evaluator-contract";

type WorkflowLinkCheck =
  | Readonly<{ isRight: true }>
  | Readonly<{
      isRight: false;
      message: string;
      refusal: {
        fault: "customer";
        meta: { fieldErrors: { workflowId: string[] }; formErrors: string[] };
      };
    }>;

/**
 * Whether an evaluator of this type has the workflow it needs. Only a workflow evaluator links
 * one, and it always does: an unlinked one would fall back to native execution, and a linked code
 * one would archive the workflow with it.
 */
export function checkWorkflowLink({
  type,
  workflowId,
}: {
  type: EvaluatorType;
  workflowId: string | null | undefined;
}): WorkflowLinkCheck {
  if ((type === "workflow") === Boolean(workflowId)) return { isRight: true };

  const message =
    type === "workflow"
      ? 'A "workflow" evaluator needs the workflowId of the workflow it wraps.'
      : 'Only a "workflow" evaluator names a workflowId.';
  return {
    isRight: false,
    message,
    refusal: {
      fault: "customer",
      meta: { fieldErrors: { workflowId: [message] }, formErrors: [] },
    },
  };
}
