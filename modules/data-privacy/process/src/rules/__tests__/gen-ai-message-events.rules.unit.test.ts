/**
 * Spec: modules/data-privacy/specs/message-event-text-drop.feature
 */
import type { ContentCategory, StoredFieldGroup } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { droppedFieldFilterOf, judgeStoredGroup } from "../stored-content-fields.rules.ts";

function verdictOf(group: Partial<StoredFieldGroup>, dropped: ContentCategory[]) {
  return judgeStoredGroup({
    dropped: new Set(dropped),
    group: {
      signal: "log",
      scopeName: "strands.telemetry.tracer",
      recordName: "gen_ai.user.message",
      fieldNames: [],
      hasBody: false,
      ...group,
    },
  });
}

type JudgedCase = [string, Partial<StoredFieldGroup>, ContentCategory[], string];

describe("records stored before a category was dropped", () => {
  /** @scenario "Stored GenAI message records are found by the text fields the drop removes" */
  it.each<JudgedCase>([
    [
      "a user message holding content, input dropped",
      { fieldNames: ["content"] },
      ["input"],
      "other_app",
    ],
    [
      "a user message holding content, output dropped",
      { fieldNames: ["content"] },
      ["output"],
      "none",
    ],
    [
      "a choice holding message, output dropped",
      { recordName: "gen_ai.choice", fieldNames: ["message"] },
      ["output"],
      "other_app",
    ],
    [
      "an application's own record holding content and message",
      { scopeName: "acme.app", recordName: "acme.note", fieldNames: ["content", "message"] },
      ["input", "output", "system", "tools"],
      "none",
    ],
  ])("judges %s", (_, group, dropped, verdict) => {
    expect(verdictOf(group, dropped)).toBe(verdict);
  });

  it("looks for the text fields only when a message event's category is dropped", () => {
    expect(droppedFieldFilterOf(new Set(["input"])).logFields).toContain("content");
    expect(droppedFieldFilterOf(new Set()).logFields).not.toContain("content");
  });
});
