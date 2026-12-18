/**
 * The check that the server the target dials over the native protocol holds the source's own
 * table, before a replace deletes a row. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { sourceIdentityRefusal } from "../organization-copy.source-identity.ts";

const table = "trace_summaries";
const address = "own:9000";

describe("given the table the target reads by remote() and the source's own table", () => {
  describe("when both servers give it the same id", () => {
    /** @scenario "A copy back that cannot reach the organization's server deletes nothing" */
    it("passes", () => {
      expect(sourceIdentityRefusal({ table, address, direct: "a1", remote: "a1" })).toBeUndefined();
    });
  });

  describe("when the native address reaches another server", () => {
    /** @scenario "A copy back that cannot reach the organization's server deletes nothing" */
    it("refuses, naming the table, the address and the variable to check", () => {
      expect(sourceIdentityRefusal({ table, address, direct: "a1", remote: "b2" })).toBe(
        "The target reads trace_summaries at own:9000 from another server than the source (id b2, the source's is a1): check CLICKHOUSE_COPY_SOURCE_ADDRESS",
      );
    });
  });

  describe("when the server at the native address has no such table", () => {
    /** @scenario "A copy back that cannot reach the organization's server deletes nothing" */
    it("refuses, saying the target found no table there", () => {
      expect(sourceIdentityRefusal({ table, address, direct: "a1", remote: undefined })).toBe(
        "The target finds no trace_summaries at own:9000, so it reaches another server than the source: check CLICKHOUSE_COPY_SOURCE_ADDRESS",
      );
    });
  });

  describe("when the source's database gives its tables no id", () => {
    /** @scenario "A copy back that cannot reach the organization's server deletes nothing" */
    it("refuses, since a zero or missing id proves nothing", () => {
      const zero = "00000000-0000-0000-0000-000000000000";

      expect(sourceIdentityRefusal({ table, address, direct: zero, remote: zero })).toContain(
        "gives trace_summaries no id",
      );
      expect(
        sourceIdentityRefusal({ table, address, direct: undefined, remote: undefined }),
      ).toBeDefined();
    });
  });
});
