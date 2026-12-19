/**
 * The live UI-action line is advertised only when the flag has opened the
 * channel AND a chip says the user is on a page that can be driven, so the
 * agent never spends a turn on a dark route.
 */
import { describe, expect, it } from "vitest";

import {
  disabledLangySkillIds,
  LANGY_SKILL_GATES,
  langyRunTurnContextOf,
  langyTurnContextSchema,
  renderLangyTurnContext,
} from "../langy-turn-context.ts";

const experimentChip = { kind: "experiment", ref: "my-exp", label: "my-exp" } as const;

const explorerViewChip = {
  kind: "filter",
  ref: "data source: traces; time range: Last 30 days",
  label: "Traces · All · Last 30 days",
} as const;

describe("renderLangyTurnContext - the live UI-action line", () => {
  describe("given the UI-action surface is open", () => {
    it("tells the agent the page can be driven live", () => {
      const block = renderLangyTurnContext({
        context: { pageContext: [experimentChip] },
        isUiActionSurfaceOpen: true,
      });

      expect(block).toContain("langwatch ui actions");
      expect(block).toContain("langwatch ui call");
    });
  });

  describe("given the UI-action surface is closed", () => {
    it("says nothing about the commands the dispatch route would refuse", () => {
      const block = renderLangyTurnContext({
        context: { pageContext: [experimentChip] },
        isUiActionSurfaceOpen: false,
      });

      expect(block).not.toContain("langwatch ui actions");
      expect(block).not.toContain("langwatch ui call");
      // The flag closes ONE channel; it does not blind the agent to the screen.
      expect(block).toContain("my-exp");
    });
  });

  describe("given the Trace Explorer's view chip", () => {
    /** @scenario "The traces page chips advertise live UI actions" */
    it("tells the agent the Explorer can be driven live", () => {
      const block = renderLangyTurnContext({
        context: { pageContext: [explorerViewChip] },
        isUiActionSurfaceOpen: true,
      });

      expect(block).toContain("langwatch ui actions");
    });
  });

  describe("given the Trace Explorer's selection chip", () => {
    /** @scenario "The traces page chips advertise live UI actions" */
    it("advertises the page the selection was made on", () => {
      const block = renderLangyTurnContext({
        context: {
          pageContext: [{ kind: "selection", ref: "t1,t2,t3", label: "3 traces selected" }],
        },
        isUiActionSurfaceOpen: true,
      });

      expect(block).toContain("langwatch ui actions");
    });
  });

  describe("given a page with no UI-action manifest", () => {
    it("stays silent even with the surface open", () => {
      const block = renderLangyTurnContext({
        context: { pageContext: [{ kind: "trace", ref: "abc123", label: "trace abc" }] },
        isUiActionSurfaceOpen: true,
      });

      expect(block).not.toContain("langwatch ui actions");
    });
  });
});

describe("renderLangyTurnContext - the board on screen", () => {
  /** @scenario "Langy reads the board on screen as the place a chart goes" */
  it("names the board as where a chart goes, and a separate board as the user's call", () => {
    const block = renderLangyTurnContext({
      context: {
        pageContext: [
          {
            kind: "dashboard",
            ref: 'dashboard "How many tokens" (id dash_42)',
            label: "dashboard: How many tokens · 30d · 1d",
          },
        ],
      },
      isUiActionSurfaceOpen: false,
    });

    expect(block).toContain("the dashboard they are on");
    expect(block).toContain("a chart they ask for here goes on it");
    expect(block).toContain("unless they name a separate board");
    expect(block).toContain("dash_42");
  });
});

describe("the daily-insights skill, which a scheduled run's brief names", () => {
  describe("given the skills a turn withholds from the model", () => {
    /** @scenario "The daily-insights skill is never withheld from a turn" */
    it.each([true, false])("is not withheld with the gate flag %s", (flagOn) => {
      expect(LANGY_SKILL_GATES).not.toHaveProperty("daily-insights");
      expect(disabledLangySkillIds(() => flagOn)).not.toContain("daily-insights");
    });
  });

  describe("given a skill chip that names it", () => {
    /** @scenario "A skill chip cannot name the daily-insights skill" */
    it("is refused at the turn boundary", () => {
      const chip = { id: "daily-insights", label: "Daily insights" };

      expect(langyTurnContextSchema.validate({ skills: [chip] })).toBe(false);
      expect(langyTurnContextSchema.validate({ skills: [{ ...chip, id: "tracing" }] })).toBe(true);
    });
  });
});

describe("langyRunTurnContextOf", () => {
  /** @scenario "A team turn names its traces and evaluations to Langy" */
  it("frames a run's trace and evaluation ids in the prompt like the panel's chips", () => {
    const context = langyRunTurnContextOf({
      traceIds: ["trace-1"],
      evaluationIds: ["evaluation-1"],
    });

    expect(langyTurnContextSchema.validate(context)).toBe(true);
    const block = renderLangyTurnContext({ context, isUiActionSurfaceOpen: false });
    expect(block).toContain("id: trace-1");
    expect(block).toContain("ref: evaluation-1");
  });

  it("names nothing when the run names no ids, and keeps within the chip limit", () => {
    expect(langyRunTurnContextOf({})).toEqual({});
    const many = langyRunTurnContextOf({
      traceIds: Array.from({ length: 20 }, (_, index) => `trace-${index}`),
    });
    expect(langyTurnContextSchema.validate(many)).toBe(true);
  });
});
