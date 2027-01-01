import { HandledError } from "@langwatch/handled-error";

/** Workflow's refusal for a workflow the project has no more, such as an archived one. */
export function isWorkflowNotFound(error: unknown): boolean {
  return HandledError.isHandled(error) && error.code === "workflow_not_found";
}
