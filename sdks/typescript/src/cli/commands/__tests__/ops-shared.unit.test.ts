import { afterEach, describe, expect, it, vi } from "vitest";

import { readCommandError, renderErrorForHumans } from "../../utils/errorOutput";
import { staffAccessFetch } from "../ops/_shared";

/** What the CLI reads when `platform.logs` answers 503 with this body. */
const failureOf = async (body: unknown) => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 503 }));
  const thrown: unknown = await staffAccessFetch({
    method: "POST",
    path: "/api/staff-access/functions/platform.logs",
    bearer: "lwsa_test",
    endpoint: "https://app.langwatch.test",
  }).catch((error: unknown) => error);
  return readCommandError(thrown);
};

describe("given a staff function call answered with a server error", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("reads a masked error with its status, never as a network failure", async () => {
    const failure = await failureOf({
      code: "internal_error",
      message: "An unknown error occurred",
    });
    expect(failure).toMatchObject({ code: "internal_error", httpStatus: 503, isHandled: false });
  });

  it("keeps the code, the store and the tips of a refusal the platform named", async () => {
    const failure = await failureOf({
      code: "staff_observability_not_configured",
      message: "The store is not configured on this deployment.",
      meta: { store: "logs" },
      tips: ["Deploy the log reader"],
    });
    expect(failure).toMatchObject({
      code: "staff_observability_not_configured",
      httpStatus: 503,
      meta: { store: "logs" },
      suggestions: ["Deploy the log reader"],
    });
    expect(renderErrorForHumans(failure)).toContain("Deploy the log reader");
  });
});
