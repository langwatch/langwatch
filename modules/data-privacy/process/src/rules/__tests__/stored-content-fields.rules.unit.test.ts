import type {
  ContentCategory,
  StoredFieldGroup,
  StoredFieldVerdict,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { droppedFieldFilterOf, judgeStoredGroup } from "../stored-content-fields.rules.ts";

const CLAUDE_LOGS = "com.anthropic.claude_code.events";

type JudgedCase = {
  name: string;
  group: Partial<StoredFieldGroup>;
  dropped: ContentCategory[];
  verdict: StoredFieldVerdict;
};

function verdictOf({
  dropped,
  ...group
}: { dropped: ContentCategory[] } & Partial<StoredFieldGroup>) {
  return judgeStoredGroup({
    dropped: new Set(dropped),
    group: {
      signal: "log",
      scopeName: "acme.app",
      recordName: "chat",
      fieldNames: [],
      hasBody: true,
      ...group,
    },
  });
}

describe("judgeStoredGroup", () => {
  /** @scenario "A stored record counts only for a field its project's rules drop" */
  it.each<JudgedCase>([
    {
      name: "a coding agent's prompt when input is dropped",
      group: { scopeName: CLAUDE_LOGS, recordName: "user_prompt", fieldNames: ["prompt"] },
      dropped: ["input"],
      verdict: "coding_agent",
    },
    {
      name: "a coding agent's prompt when only output is dropped",
      group: { scopeName: CLAUDE_LOGS, recordName: "user_prompt", fieldNames: ["prompt"] },
      dropped: ["output"],
      verdict: "none",
    },
    {
      name: "a coding agent's body, which repeats the event's name",
      group: { scopeName: CLAUDE_LOGS, recordName: "user_prompt" },
      dropped: ["input"],
      verdict: "none",
    },
    {
      name: "a coding agent's raw request",
      group: { scopeName: CLAUDE_LOGS, recordName: "api_request_body", fieldNames: ["body"] },
      dropped: ["input"],
      verdict: "coding_agent",
    },
    {
      name: "a coding agent's raw request when only output is dropped",
      group: { scopeName: CLAUDE_LOGS, recordName: "api_request_body", fieldNames: ["body"] },
      dropped: ["output"],
      verdict: "none",
    },
    {
      name: "another app's plain input field, which is its own",
      group: { fieldNames: ["input", "output"] },
      dropped: ["input", "output"],
      verdict: "none",
    },
    {
      name: "another app's prompt field, which is its own",
      group: { fieldNames: ["prompt"] },
      dropped: ["input"],
      verdict: "none",
    },
    {
      name: "another app's GenAI input messages",
      group: { fieldNames: ["gen_ai.input.messages"] },
      dropped: ["input"],
      verdict: "other_app",
    },
    {
      name: "a GenAI message event, whose body is the message",
      group: { recordName: "gen_ai.user.message" },
      dropped: ["input"],
      verdict: "other_app",
    },
    {
      name: "a GenAI message event without a body",
      group: { recordName: "gen_ai.user.message", hasBody: false },
      dropped: ["input"],
      verdict: "none",
    },
    {
      name: "an application's own log line",
      group: {},
      dropped: ["input", "output", "system", "tools"],
      verdict: "none",
    },
    {
      name: "a coding agent's error text on a metric",
      group: {
        signal: "metric",
        scopeName: "gemini-cli",
        recordName: "gemini_cli.api.error.count",
        fieldNames: ["error.message"],
      },
      dropped: ["input"],
      verdict: "coding_agent",
    },
    {
      name: "another app's error text on a metric",
      group: { signal: "metric", fieldNames: ["error.message"] },
      dropped: ["input"],
      verdict: "none",
    },
  ])("$name: $verdict", ({ group, dropped, verdict }) => {
    expect(verdictOf({ ...group, dropped })).toBe(verdict);
  });
});

describe("droppedFieldFilterOf", () => {
  /** @scenario "A project that drops nothing has no field to look for" */
  it("names no field, event or scope when nothing is dropped", () => {
    expect(droppedFieldFilterOf(new Set())).toEqual({
      logFields: [],
      metricFields: [],
      bodyEvents: [],
      bodyScopes: [],
    });
  });
});
