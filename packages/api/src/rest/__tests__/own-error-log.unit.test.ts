/** Spec: specs/observability/ai-error-content.feature */
import { createLoggerFactory } from "@langwatch/observability";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BadRequestError,
  ForbiddenError,
  InternalServerError,
  NotFoundError,
  UnauthorizedError,
  UnprocessableEntityError,
} from "../response.ts";

const SENTENCE = "The setup guide could not be opened";

function loggedErrorOf(error: Error): { message: string; status?: number } {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    createLoggerFactory({ environment: "test", level: "info" })
      .createLogger("test")
      .warn({ error }, "it failed");
    return JSON.parse(stdout.mock.calls.map(([chunk]) => String(chunk)).join("")).error;
  } finally {
    stdout.mockRestore();
  }
}

describe("logging an HTTP error of our own", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "An HTTP error of our own keeps its sentence" */
  it.each([
    [400, new BadRequestError(SENTENCE)],
    [401, new UnauthorizedError(SENTENCE)],
    [403, new ForbiddenError(SENTENCE)],
    [404, new NotFoundError(SENTENCE)],
    [422, new UnprocessableEntityError(SENTENCE)],
    [500, new InternalServerError(SENTENCE)],
  ])("keeps the sentence and the status of a %i, plain and wrapped", (status, error) => {
    const wrapped = new Error("Could not start the tour", { cause: error });

    expect(loggedErrorOf(error)).toMatchObject({ message: SENTENCE, status });
    expect(loggedErrorOf(wrapped).message).toContain("Could not start the tour");
    expect(loggedErrorOf(wrapped).message).toContain(SENTENCE);
  });
});
