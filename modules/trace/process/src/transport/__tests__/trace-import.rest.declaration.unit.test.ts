/** The import door serves its settings and the import itself on one path. */
import { describe, expect, it } from "vitest";

import { TRACE_IMPORT_PATH, traceImportRest } from "../trace-import.rest.ts";

describe("the import door", () => {
  describe("given the declaration a process mounts", () => {
    it("serves the settings and the import on one path", () => {
      const { routes } = traceImportRest.router();

      expect(routes.map(({ operation, path }) => [operation, path])).toEqual([
        ["getTraceImportSettings", TRACE_IMPORT_PATH],
        ["importTraces", TRACE_IMPORT_PATH],
      ]);
    });
  });
});
