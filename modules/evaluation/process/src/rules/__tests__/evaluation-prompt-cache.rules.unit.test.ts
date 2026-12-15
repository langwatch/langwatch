/**
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { describe, expect, it } from "vitest";

import {
  isStableSelection,
  promptCacheTtlOf,
  stableVariablesOf,
} from "../evaluation-prompt-cache.rules.ts";

function planOf(variables: { name: string; text: string; appFunction?: string | null }[]) {
  return {
    variables: variables.map((variable) => ({ appFunction: null, ...variable })),
  };
}

describe("stableVariablesOf", () => {
  /** @scenario The agent's system instructions are sent ahead of the per-trace content */
  it("keeps the variables that read only system instructions, in the query's order", () => {
    const plan = planOf([
      { name: "input", text: "CapturedInput" },
      { name: "system_prompt", text: "Attributes['gen_ai.system_instructions']" },
      { name: "output", text: "CapturedOutput" },
      { name: "rules", text: "toString(SpanAttributes['llm.system_prompt'])" },
    ]);

    expect(stableVariablesOf(plan)).toEqual(["system_prompt", "rules"]);
  });

  /** @scenario The agent's system instructions are sent ahead of the per-trace content */
  it("leaves out anything that also reads a per-trace column, another attribute or an app function", () => {
    const plan = planOf([
      { name: "mixed", text: "concat(Attributes['gen_ai.system_instructions'], CapturedInput)" },
      { name: "user", text: "Attributes['metadata.user_id']" },
      { name: "digest", text: "llm_readable_trace(TraceId)", appFunction: "llm_readable_trace" },
      { name: "plain", text: "'a fixed text'" },
    ]);

    expect(stableVariablesOf(plan)).toEqual([]);
    expect(stableVariablesOf(null)).toEqual([]);
  });

  it("reads a system key only at the end of the attribute name", () => {
    expect(isStableSelection("Attributes['gen_ai.system_instructions']")).toBe(true);
    expect(isStableSelection("Attributes['metadata.system_prompt']")).toBe(true);
    expect(isStableSelection("Attributes['metadata.system_prompt_version_note']")).toBe(false);
  });

  /** @scenario The agent's system instructions are sent ahead of the per-trace content */
  it("reads a selection with its alias, in either case, as the expression alone", () => {
    expect(isStableSelection("Attributes['app.system_prompt'] AS system_prompt")).toBe(true);
    expect(isStableSelection("Attributes['app.system_prompt'] as system_prompt")).toBe(true);
    expect(
      isStableSelection("concat(Attributes['app.system_prompt'], CapturedInput) AS mixed"),
    ).toBe(false);
  });
});

describe("promptCacheTtlOf", () => {
  /** @scenario The cache lifetime follows the monitor's matches in the last hour */
  it("keeps five minutes from one match every five minutes, an hour from four an hour, else none", () => {
    expect(promptCacheTtlOf({ runsLastHour: 120 })).toBe("5m");
    expect(promptCacheTtlOf({ runsLastHour: 12 })).toBe("5m");
    expect(promptCacheTtlOf({ runsLastHour: 11 })).toBe("1h");
    expect(promptCacheTtlOf({ runsLastHour: 4 })).toBe("1h");
    expect(promptCacheTtlOf({ runsLastHour: 3 })).toBe("none");
    expect(promptCacheTtlOf({ runsLastHour: 0 })).toBe("none");
  });
});
