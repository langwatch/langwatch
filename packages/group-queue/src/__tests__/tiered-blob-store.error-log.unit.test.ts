/** @see specs/observability/ai-error-content.feature */
import { createLoggerFactory } from "@langwatch/observability";
import { describe, expect, it, vi } from "vitest";

import { createTenantId } from "../storage.ts";
import { TransientBlobStoreError } from "../tieredBlobStore.ts";

const ADDRESS = "s3://acme-bucket/zq7marka";

describe("given a stored payload that cannot be read", () => {
  describe("when the failure is logged", () => {
    /** @scenario "An error that keeps a request or a storage address is logged without it" */
    it("keeps the type and drops the address of the object", () => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const logger = createLoggerFactory({ environment: "test", level: "debug" }).createLogger(
        "group-queue",
      );
      const error = new TransientBlobStoreError({
        projectId: createTenantId("project-abc"),
        hash: "deadbeef",
        cause: new Error(`connection to ${ADDRESS} was reset`),
      });

      logger.warn({ error }, "failed to read the payload");
      const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      stdout.mockRestore();

      expect(written).toContain("TransientBlobStoreError");
      expect(written).not.toContain(ADDRESS);
    });
  });
});
