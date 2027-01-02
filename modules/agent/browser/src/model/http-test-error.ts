import type { HttpTestErrorExplanation, HttpTestResult } from "@langwatch/agent-contract/http-test";
import { explainSerializedError } from "@langwatch/handled-error/presentation";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { nodeErrorToDomainError } from "@langwatch/workflow-contract";

/**
 * A failure the engine named reads in the registry's words, as on main's test panel
 * ("That address isn't allowed", not `ssrf_blocked`); the raw message stays beneath it.
 */
export const explainTestError: HttpTestErrorExplanation = ({ errorCode, errorMeta }) => {
  const coded = errorCode
    ? explainSerializedError({
        ...nodeErrorToDomainError({ errorType: errorCode }),
        ...(errorMeta ? { meta: errorMeta } : {}),
      })
    : null;
  if (!coded?.isRegistered) return { title: "The test request failed" };
  return { title: coded.title, ...(coded.description ? { description: coded.description } : {}) };
};

/**
 * A test the server refused with a handled error carries its code, so the panel presents the
 * registry's words for it; any other failure keeps its message.
 */
export function failedTestResult({ error }: { error: unknown }): HttpTestResult {
  const handled = readHandledError(error);
  if (handled) return { success: false, errorCode: handled.code, errorMeta: handled.meta };
  return { success: false, error: error instanceof Error ? error.message : "Unknown error" };
}
