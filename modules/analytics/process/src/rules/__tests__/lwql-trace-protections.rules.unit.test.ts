/**
 * Hydration hands the caller's LangWatchQL protections to the Trace peer, which reads every
 * content category it is given; a partial category record would throw there.
 * @see ../lwql-trace-protections.rules.ts
 */
import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { traceProtectionsOf } from "../lwql-trace-protections.rules.ts";

const VISIBLE = { canSee: true, restrictVisibleTo: null };
const HIDDEN = { canSee: false, restrictVisibleTo: null };

const TOOLS_ONLY_RESTRICTED: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { tools: { canSee: false } },
};

describe("given a caller whose project restricts only the tools content category", () => {
  /** @scenario "Tool-call content is gated by the tools category, not by input" */
  it("tells the Trace peer every category, with tool calls hidden", () => {
    expect(traceProtectionsOf({ protections: TOOLS_ONLY_RESTRICTED })).toEqual({
      canSeeCosts: true,
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      contentCategories: { input: VISIBLE, output: VISIBLE, system: VISIBLE, tools: HIDDEN },
    });
  });
});

describe("given protections that name no content categories", () => {
  /** @scenario "Tool-call content is gated by the tools category, not by input" */
  it("shows tool calls, as span reads do, and system instructions follow captured input", () => {
    const { contentCategories: _absent, ...bare } = TOOLS_ONLY_RESTRICTED;

    expect(
      traceProtectionsOf({ protections: { ...bare, canSeeCapturedInput: false } })
        .contentCategories,
    ).toEqual({ input: HIDDEN, output: VISIBLE, system: HIDDEN, tools: VISIBLE });
  });
});
