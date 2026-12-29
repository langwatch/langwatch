/**
 * @vitest-environment jsdom
 * @see specs/auth/sign-up-screening.feature
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }));

vi.mock("../../../studio-host/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1" } }),
}));
vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    scenarios: { testHttpAgent: { useMutation: () => ({ mutateAsync, isPending: false }) } },
  },
}));

import { useHttpTest } from "../index.ts";

const test = async () => {
  const { result } = renderHook(() =>
    useHttpTest({
      url: "https://agent.example.com",
      method: "POST",
      headers: [],
      auth: undefined,
      outputPath: "$.output",
      bodyTemplate: "{}",
    }),
  );
  return result.current.handleTest({});
};

afterEach(() => mutateAsync.mockReset());

describe("useHttpTest()", () => {
  /** @scenario "Every screen a held person can be refused on shows the held message" */
  it("answers with a refusal's code and what came with it, for the panel to word", async () => {
    const code = "account_under_review";
    const meta = { deployment: "self_hosted" };
    mutateAsync.mockRejectedValue(
      Object.assign(new Error(code), {
        data: { error: { code, meta, httpStatus: 403 } },
      }),
    );

    await expect(test()).resolves.toEqual({
      success: false,
      errorCode: code,
      errorMeta: meta,
    });
  });

  it("keeps the message of a failure that carries no code", async () => {
    mutateAsync.mockRejectedValue(new Error("socket closed"));

    await expect(test()).resolves.toEqual({ success: false, error: "socket closed" });
  });
});
