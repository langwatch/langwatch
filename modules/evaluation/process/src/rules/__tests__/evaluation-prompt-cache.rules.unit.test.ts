import type { Span } from "@langwatch/trace-contract";
/**
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { describe, expect, it } from "vitest";

import {
  isStableSelection,
  judgeStableContextOf,
  promptCacheTtlOf,
  stableVariablesOf,
  traceSystemInstructionsOf,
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

function spanWith({
  id,
  startedAt,
  instructions,
}: {
  id: string;
  startedAt: number;
  instructions?: unknown;
}) {
  return {
    span_id: id,
    trace_id: "trace-1",
    type: "llm",
    timestamps: { started_at: startedAt, finished_at: startedAt + 1 },
    params: instructions === undefined ? {} : { "gen_ai.system_instructions": instructions },
  } as Span;
}

describe("traceSystemInstructionsOf", () => {
  /** @scenario The trace's own system instructions join the stable context with no query change */
  it("reads the earliest span that carries system instructions, content blocks included", () => {
    const spans = [
      spanWith({ id: "b", startedAt: 20, instructions: "The sub-agent's rules" }),
      spanWith({ id: "c", startedAt: 5 }),
      spanWith({
        id: "a",
        startedAt: 10,
        instructions: [{ type: "text", content: "The agent's rules" }],
      }),
    ];

    expect(traceSystemInstructionsOf(spans)).toBe("The agent's rules");
    expect(traceSystemInstructionsOf([spanWith({ id: "c", startedAt: 5 })])).toBe("");
    expect(traceSystemInstructionsOf(undefined)).toBe("");
  });
});

describe("judgeStableContextOf", () => {
  const instructions = "Never promise refunds.";

  /** @scenario The trace's own system instructions join the stable context with no query change */
  it("adds the trace's system instructions after the selected stable variables", () => {
    expect(
      judgeStableContextOf({
        variables: { policy: "Be kind.", input: "hi" },
        stableVariables: ["policy"],
        instructions,
      }),
    ).toEqual({
      values: { policy: "Be kind.", system_instructions: "Never promise refunds." },
      names: ["policy", "system_instructions"],
      contextOnly: ["system_instructions"],
    });
  });

  /** @scenario The trace's own system instructions join the stable context with no query change */
  it("sends them once when a selected stable variable already carries the same text", () => {
    expect(
      judgeStableContextOf({
        variables: { system_prompt: "Never promise refunds." },
        stableVariables: ["system_prompt"],
        instructions,
      }),
    ).toEqual({
      values: { system_prompt: "Never promise refunds." },
      names: ["system_prompt"],
      contextOnly: [],
    });
  });

  /** @scenario The trace's own system instructions join the stable context with no query change */
  it("fills a selected system_instructions variable that carries no text", () => {
    expect(
      judgeStableContextOf({
        variables: { system_instructions: "" },
        stableVariables: ["system_instructions"],
        instructions,
      }),
    ).toEqual({
      values: { system_instructions: "Never promise refunds." },
      names: ["system_instructions"],
      contextOnly: ["system_instructions"],
    });
    expect(
      judgeStableContextOf({
        variables: {},
        stableVariables: ["system_instructions"],
        instructions,
      }),
    ).toEqual({
      values: { system_instructions: "Never promise refunds." },
      names: ["system_instructions"],
      contextOnly: ["system_instructions"],
    });
  });
});
