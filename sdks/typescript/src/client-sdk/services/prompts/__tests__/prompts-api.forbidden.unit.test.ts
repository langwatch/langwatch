/**
 * A prompt command refused with a body-less 403 (tasks#1132): the service's error keeps
 * the status, so the CLI document reads it as missing access rather than a network fault.
 */
import { readCliErrorDocument } from "@langwatch/handled-error/langwatch-handled-error";
import createClient from "openapi-fetch";
import { describe, expect, it } from "vitest";

import { readCommandError, renderErrorAsJson } from "@/cli/utils/errorOutput";
import type { paths } from "@/internal/generated/openapi/api-client";

import { PromptsApiError } from "../errors";
import { PromptsApiService, type ConfigData } from "../prompts-api.service";

const serviceRefusingWithNoBody = () =>
  new PromptsApiService({
    langwatchApiClient: createClient<paths>({
      baseUrl: "http://langwatch.test",
      fetch: async () => new Response(null, { status: 403 }),
    }),
  });

/** The CLI's machine document for a thrown error, as `--format json` prints it. */
const documentFor = (error: unknown) => {
  const read = readCliErrorDocument(renderErrorAsJson(readCommandError(error)));
  if (read.kind !== "error") throw new Error("no CLI error document was rendered");
  return read.error;
};

const expectMissingAccess = (error: unknown) => {
  expect(error).toBeInstanceOf(PromptsApiError);
  const document = documentFor(error);
  const advice = (document.suggestions ?? []).join(" ");

  expect(document.code).toBe("forbidden");
  expect(document.httpStatus).toBe(403);
  expect(advice).not.toBe("");
  expect(advice).not.toMatch(/log ?in|sign in|re-authenticate/i);
  expect(advice).not.toMatch(/\bplan\b|upgrade|network|reachable/i);
};

describe("given the platform refuses a prompt request with a 403 and no body", () => {
  describe("when the prompts are listed", () => {
    /** @scenario "A refusal the CLI could not read says access is missing, not that the login lapsed" */
    /** @scenario "A refusal the CLI could not read is neither a plan limit nor a network failure" */
    it("reads as missing access, never as a network fault or a lapsed login", async () => {
      const error = await serviceRefusingWithNoBody()
        .getAll()
        .catch((thrown: unknown) => thrown);

      expectMissingAccess(error);
    });
  });

  describe("when a prompt is synced", () => {
    /** @scenario "A refusal the CLI could not read says access is missing, not that the login lapsed" */
    /** @scenario "A refusal the CLI could not read is neither a plan limit nor a network failure" */
    it("reads as missing access rather than an invalid response body", async () => {
      const error = await serviceRefusingWithNoBody()
        .sync({ name: "greeting", configData: {} as ConfigData })
        .catch((thrown: unknown) => thrown);

      expectMissingAccess(error);
    });
  });
});
