import { describe, expect, it } from "vitest";

import { queryLineRoles } from "../online-evaluation-query-roles.ts";

describe("queryLineRoles", () => {
  /** @scenario "The Query view tints the selections and the filters of a statement" */
  it("marks the selection lines and the WHERE lines of a multi-line statement", () => {
    const statement = [
      "SELECT",
      "  TraceId,",
      "  CapturedInput AS input",
      "FROM traces",
      "WHERE Status = 'error'",
      "  AND Model = 'gpt-5'",
    ].join("\n");

    expect(queryLineRoles(statement)).toEqual([
      undefined,
      "selection",
      "selection",
      undefined,
      "filter",
      "filter",
    ]);
  });

  it("marks a one-line statement with conditions as a filter", () => {
    expect(queryLineRoles("SELECT TraceId, Input FROM traces WHERE Status = 'error'")).toEqual([
      "filter",
    ]);
  });

  it("marks a one-line statement without conditions as a selection", () => {
    expect(queryLineRoles("SELECT TraceId, Input FROM traces")).toEqual(["selection"]);
  });

  it("ignores clause words inside quoted text", () => {
    expect(queryLineRoles("SELECT 'where to?' AS q\nFROM traces")).toEqual([
      "selection",
      undefined,
    ]);
  });
});
