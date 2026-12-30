/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Executing a prompt reaches the workflow runner, so it carries `runsCode`.
 */
import type { RestTransportRoute } from "@langwatch/api/rest";
import { describe, expect, it } from "vitest";

import { promptExecuteRest } from "../prompt-execute.rest.ts";

/** The REST operations marked `runsCode`. */
function restRunsCode(
  ...routers: readonly Readonly<{ routes: readonly RestTransportRoute<unknown>[] }>[]
): string[] {
  return routers
    .flatMap((router) => router.routes)
    .filter((route) => route.runsCode)
    .map((route) => route.operation)
    .toSorted();
}

describe("prompt runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks the prompt execution runsCode", () => {
    expect(restRunsCode(promptExecuteRest.router())).toEqual(["promptExecute"]);
  });
});
