import { explainHandledError } from "@langwatch/handled-error/presentation";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

/** A sample's row when its evaluation could not run: the registry's words, or its own. */
export function runFailureText({ error }: { error: { message: string } }): string {
  const handled = readHandledError(error);
  if (!handled) return error.message;
  const { title, description } = explainHandledError(handled);
  return description ? `${title}. ${description}` : title;
}
