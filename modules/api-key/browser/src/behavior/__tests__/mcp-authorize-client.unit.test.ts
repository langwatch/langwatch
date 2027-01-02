/** @see specs/auth/sign-up-screening.feature */
import { explainAnyError } from "@langwatch/handled-error/presentation";
import { afterEach, describe, expect, it, vi } from "vitest";

import { authorizeMcpClient } from "../mcp-authorize-client.ts";

const REQUEST = {
  projectId: "proj-1",
  redirect_uri: "https://app.example/cb",
  state: "st-1",
  client_id: "client-1",
  code_challenge: "chal",
  code_challenge_method: "S256",
};

const answering = (body: unknown, status: number) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body, { status })),
  );

afterEach(() => vi.unstubAllGlobals());

describe("authorizeMcpClient()", () => {
  /** @scenario "Every screen a held person can be refused on shows the held message" */
  it("keeps a refusal that carries our code, so the screen can word it", async () => {
    answering(
      {
        type: "invalid_request_error",
        code: "account_under_review",
        message: "account_under_review",
        retryable: false,
      },
      403,
    );

    const answer = await authorizeMcpClient(REQUEST);

    expect(answer.ok).toBe(false);
    expect(explainAnyError(answer.refusal).title).toBe("We're checking your account");
  });

  it.each([
    ["alone", {}],
    ["beside a code", { code: "project_not_eligible" }],
  ])("keeps an OAuth refusal's own words, with no refusal to look up: %s", async (_case, more) => {
    answering({ error: "invalid_request", error_description: "Bad PKCE", ...more }, 400);

    await expect(authorizeMcpClient(REQUEST)).resolves.toEqual({
      ok: false,
      error: "invalid_request",
      error_description: "Bad PKCE",
    });
  });
});
