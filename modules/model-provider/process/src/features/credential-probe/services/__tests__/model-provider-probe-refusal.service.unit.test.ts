/** @see specs/observability/ai-error-content.feature */
import type * as observabilityModule from "@langwatch/observability";
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleHttpError, type ProbeResponse } from "../model-provider-probe-refusal.service.ts";

/** The application's logger with its filter, at a level that writes every line. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "debug" }) };
});

describe("a credential check the provider refuses", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "Text that arrived from outside is logged by its length" */
  it("logs the provider's code and the length of its sentence", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const body = { error: { code: "invalid_api_key", message: "Incorrect key: zq7marka" } };
    const response = { ok: false, status: 401, text: async () => JSON.stringify(body) };

    const refused = await handleHttpError({
      response: response as unknown as ProbeResponse,
      context: { provider: "openai", apiKey: "sk-test" } as Parameters<
        typeof handleHttpError
      >[0]["context"],
    });
    const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");

    expect(refused.domainError?.code).toBe("provider_key_invalid");
    expect(JSON.parse(line)).toMatchObject({
      provider: "openai",
      status: 401,
      code: "invalid_api_key",
      messageLength: 23,
    });
    expect(line).not.toContain("zq7marka");
  });
});
