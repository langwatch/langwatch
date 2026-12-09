/**
 * A dataset command refused with a body-less 403 (tasks#1132): the real client reads the
 * empty answer, the dataset service maps it, and the command's handler renders it.
 */
import createClient from "openapi-fetch";
import type { Ora } from "ora";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { DatasetService } from "@/client-sdk/services/datasets/dataset.service";
import { DatasetApiError, DatasetPlanLimitError } from "@/client-sdk/services/datasets/errors";
import type { paths } from "@/internal/generated/openapi/api-client";
import { NoOpLogger } from "@/logger";

import { setOutputFormat } from "../../../utils/outputScope";
import { handleDatasetCommandError } from "../error-handler";

const serviceAnswering = ({ status, body = null }: { status: number; body?: string | null }) =>
  new DatasetService({
    langwatchApiClient: createClient<paths>({
      baseUrl: "http://langwatch.test",
      fetch: async () =>
        new Response(body, { status, headers: body ? { "content-type": "application/json" } : {} }),
    }),
    logger: new NoOpLogger(),
    endpoint: "http://langwatch.test",
    apiKey: "sk-lw-test",
  });

describe("given the platform refuses a dataset list with a 403 and no body", () => {
  let log: MockInstance<typeof console.log>;

  beforeEach(() => {
    log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as (code?: number | string | null) => never);
    setOutputFormat("json");
  });

  afterEach(() => {
    setOutputFormat(undefined);
    vi.restoreAllMocks();
  });

  describe("when the command renders the failure as the machine document", () => {
    /** @scenario "A refusal the CLI could not read says access is missing, not that the login lapsed" */
    /** @scenario "A refusal the CLI could not read is neither a plan limit nor a network failure" */
    it("reads as missing access, never as a plan limit, a network fault or a lapsed login", async () => {
      const error = await serviceAnswering({ status: 403 })
        .listDatasets()
        .catch((thrown: unknown) => thrown);

      const spinner = { fail: vi.fn() } as unknown as Ora;
      expect(() => handleDatasetCommandError({ spinner, error, context: "list datasets" })).toThrow(
        "process.exit called",
      );

      const { error: document } = JSON.parse(String(log.mock.calls[0]?.[0])) as {
        error: { code: string; httpStatus: number; meta?: unknown; suggestions?: string[] };
      };
      const advice = (document.suggestions ?? []).join(" ");

      expect(document.code).toBe("forbidden");
      expect(document.httpStatus).toBe(403);
      expect(document.meta ?? {}).not.toHaveProperty("limitType");
      expect(advice).not.toBe("");
      expect(advice).not.toMatch(/log ?in|sign in|re-authenticate/i);
      expect(advice).not.toMatch(/\bplan\b|upgrade|network|reachable/i);
    });
  });
});

describe("given the platform refuses a dataset list with a 403 that names another refusal", () => {
  it("keeps it a dataset API error rather than calling it a plan limit", async () => {
    const error = await serviceAnswering({
      status: 403,
      body: JSON.stringify({ error: "permission_denied", message: "Missing datasets:view" }),
    })
      .listDatasets()
      .catch((thrown: unknown) => thrown);

    expect(error).not.toBeInstanceOf(DatasetPlanLimitError);
    expect(error).toBeInstanceOf(DatasetApiError);
    expect(error).toMatchObject({ status: 403 });
  });
});
