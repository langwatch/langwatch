/**
 * A failed copy statement never carries the source password. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { redactedCopyFailure } from "../organization-copy.errors.ts";

describe("given the target server rejects a copy statement and echoes it", () => {
  describe("when the copy fails", () => {
    /** @scenario "The source password never reaches an error" */
    it("names the table and cuts out the password, escaped or not", () => {
      const password = "it's-secret";
      const echoed = new Error(
        "Code: 279. ALL_CONNECTION_TRIES_FAILED: remoteSecure('shared:9440', 'langwatch', 'trace_summaries', 'writer', 'it\\'s-secret') or it's-secret",
      );

      const error = redactedCopyFailure({ error: echoed, table: "trace_summaries", password });

      expect(error.message).toMatch(/^Copying trace_summaries failed: Code: 279/);
      expect(error.message).not.toContain("secret");
    });
  });
});
