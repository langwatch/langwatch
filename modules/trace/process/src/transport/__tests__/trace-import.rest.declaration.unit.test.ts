/** The import door serves its settings and the import itself on one path. */
import { describe, expect, it } from "vitest";

import { traceImportRest } from "../trace-import.rest.ts";

describe("the import door", () => {
  describe("given the declaration a process mounts", () => {
    it("serves the settings and the import on /api/trace-import", () => {
      const { namespace, routes } = traceImportRest.router();

      expect(namespace).toBe("trace-import");
      expect(routes.map(({ operation, path }) => [operation, path])).toEqual([
        ["getTraceImportSettings", "/"],
        ["importTraces", "/"],
      ]);
    });
  });
});
