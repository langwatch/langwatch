// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** @see specs/observability/ai-error-content.feature */
import { createLoggerFactory } from "@langwatch/observability";
import { describe, expect, it, vi } from "vitest";

import { GenieHttpError as ListingHttpError } from "../../channels/http/http.genie-spaces.channel.ts";
import { GenieHttpError as PullHttpError } from "../../features/databricks-genie/services/databricks-genie-workspace.service.ts";

const PATH = "/api/2.0/genie/spaces";

describe("given a Databricks workspace that refuses a request", () => {
  describe("when the refusal is logged", () => {
    /** @scenario "A refused Genie request is logged with its path" */
    it.each([
      ["a pull", PullHttpError],
      ["an agent listing", ListingHttpError],
    ])("names the path and the status of %s", (_from, HttpError) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const logger = createLoggerFactory({ environment: "test", level: "debug" }).createLogger(
        "genie",
      );
      logger.error({ error: new HttpError({ status: 403, path: PATH }) }, "refused");
      const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      stdout.mockRestore();

      expect(written).toContain(`HTTP 403 (databricks genie ${PATH})`);
    });
  });
});
