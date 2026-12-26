import { handledErrorFromThrown } from "@langwatch/handled-error/langwatch-handled-error";
import { afterEach, describe, expect, it, vi } from "vitest";

import { staffAccessFetch } from "../ops/_shared";

describe("given a staff function call the platform fails without a name", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("reads as a server error with its status, never a network failure", async () => {
    const body = JSON.stringify({ code: "internal_error", message: "An unknown error occurred" });
    vi.stubGlobal("fetch", async () => new Response(body, { status: 503 }));
    const failure: unknown = await staffAccessFetch({
      method: "POST",
      path: "/api/staff-access/functions/platform.logs",
      bearer: "lwsa_test",
      endpoint: "https://app.langwatch.test",
    }).catch((error: unknown) => error);
    expect(handledErrorFromThrown(failure)).toMatchObject({
      code: "internal_error",
      httpStatus: 503,
    });
  });
});
