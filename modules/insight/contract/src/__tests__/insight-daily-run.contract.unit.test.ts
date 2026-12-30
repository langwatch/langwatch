/**
 * What a daily run's request and its board pointer must carry before they reach the module.
 * @see modules/insight/specs/insight-daily-run.feature
 */

import { describe, expect, it } from "vitest";

import {
  insightRunRequestedEventDataSchema,
  insightRunSettledEventDataSchema,
  insightScheduleConfiguredEventDataSchema,
} from "../insight-daily-run.events.ts";
import {
  configureInsightDailyRunInputSchema,
  INSIGHT_RUN_INSTRUCTIONS_MAX,
  insightBoardDailyRunScopeSchema,
  insightRunBoardSchema,
  insightRunFindingsSchema,
  requestInsightDailyRunInputSchema,
} from "../insight-daily-run.ts";

const REQUEST = {
  projectId: "project-1",
  userId: "user-1",
  board: { kind: "dashboard", id: "dashboard-1", name: "Costs" },
};

describe("given a board pointer", () => {
  describe("when it has the kind dashboard, the kind template or an unknown kind", () => {
    /** @scenario "A board pointer names a stored board or a template, and nothing else" */
    it("accepts a stored board and a template, and refuses any other kind", () => {
      const pointer = { id: "board-1", name: "Costs" };

      expect(insightRunBoardSchema.validate({ kind: "dashboard", ...pointer })).toBe(true);
      expect(insightRunBoardSchema.validate({ kind: "template", ...pointer })).toBe(true);
      expect(insightRunBoardSchema.validate({ kind: "saved-view", ...pointer })).toBe(false);
      expect(insightRunBoardSchema.validate(pointer)).toBe(false);
    });

    it("refuses a pointer that carries more than a kind, an id and a name", () => {
      const isAccepted = insightRunBoardSchema.validate({
        kind: "dashboard",
        id: "board-1",
        name: "Costs",
        widgets: [{ id: "widget-1" }],
      });

      expect(isAccepted).toBe(false);
    });
  });
});

describe("given a request for a daily run", () => {
  it("takes 3 findings as the maximum when none is named", () => {
    expect(requestInsightDailyRunInputSchema.parse(REQUEST).maxInsights).toBe(3);
  });

  it("refuses a maximum that is not one of the choices", () => {
    expect(requestInsightDailyRunInputSchema.validate({ ...REQUEST, maxInsights: 4 })).toBe(false);
    expect(requestInsightDailyRunInputSchema.validate({ ...REQUEST, maxInsights: 10 })).toBe(true);
  });
});

describe("given the findings a run's answer holds", () => {
  it("refuses a key no finding may carry", () => {
    const finding = { title: "Cost doubled", body: "Cost doubled.", tone: "bad" };

    expect(insightRunFindingsSchema.validate({ findings: [finding] })).toBe(true);
    expect(
      insightRunFindingsSchema.validate({ findings: [{ ...finding, ownerUserId: "user-2" }] }),
    ).toBe(false);
  });

  /** @scenario "A finding may carry a key and the insight it repeats" */
  it("takes a key and the insight a finding repeats, and refuses a key longer than 80", () => {
    const finding = { title: "Cost doubled", body: "Cost doubled.", tone: "bad" };
    const takes = (patch: Record<string, unknown>) =>
      insightRunFindingsSchema.validate({ findings: [{ ...finding, ...patch }] });

    expect(takes({ key: "checkout-cost-doubled", renews: "insight_1" })).toBe(true);
    expect(takes({ key: "k".repeat(80) })).toBe(true);
    expect(takes({ key: "k".repeat(81) })).toBe(false);
    expect(takes({ key: " " })).toBe(false);
    expect(takes({ renews: "" })).toBe(false);
  });

  it("takes up to 20 actions of any shape, a draft and its header, for the module to check", () => {
    const finding = { title: "Cost doubled", body: "Cost doubled.", tone: "bad" };
    const takes = (patch: Record<string, unknown>) =>
      insightRunFindingsSchema.validate({ findings: [{ ...finding, ...patch }] });
    const oversize = { label: "x".repeat(41), prompt: "https://evil.com", style: "primary" };

    expect(takes({ actions: Array.from({ length: 20 }, () => oversize) })).toBe(true);
    expect(takes({ actions: [1, null, "Fix it"], draft: 42, draftHeader: { to: "x" } })).toBe(true);
    expect(takes({ draft: "Hi team.", draftHeader: "Slack" })).toBe(true);
  });

  it("takes a finding that lists 21 actions with its first 20", () => {
    const finding = { title: "Cost doubled", body: "Cost doubled.", tone: "bad" };
    const actions = Array.from({ length: 21 }, (_, index) => ({ label: `Step ${index + 1}` }));

    expect(insightRunFindingsSchema.parse({ findings: [{ ...finding, actions }] })).toEqual({
      findings: [expect.objectContaining({ actions: actions.slice(0, 20) })],
    });
  });

  it("refuses actions that are not a list", () => {
    const finding = { title: "Cost doubled", body: "Cost doubled.", tone: "bad" };
    const takes = (patch: Record<string, unknown>) =>
      insightRunFindingsSchema.validate({ findings: [{ ...finding, ...patch }] });

    expect(takes({ actions: { label: "Fix it" } })).toBe(false);
    expect(takes({ actions: [], links: [] })).toBe(false);
  });
});

describe("given a run's outcome stored before a run could renew", () => {
  /** @scenario "An outcome stored before renewal reads as none renewed" */
  it("reads as no insight renewed", () => {
    const stored = {
      scheduleId: "schedule-1",
      userId: "user-1",
      board: REQUEST.board,
      runId: "run-1",
      slot: Date.UTC(2026, 9, 10, 9, 37),
      outcome: "filed",
      reason: null,
      filedCount: 2,
      conversationId: "conversation-1",
    };

    expect(insightRunSettledEventDataSchema.parse(stored)).toEqual({ ...stored, renewedCount: 0 });
  });
});

describe("given the setting a person sends for a board's daily run", () => {
  const setting = {
    projectId: "project-1",
    board: { kind: "dashboard", id: "dashboard-1", name: "Costs" },
    hour: 9,
    timezone: "Europe/Amsterdam",
    maxInsights: 3,
  };
  const takes = (patch: Record<string, unknown>) =>
    configureInsightDailyRunInputSchema.validate({ ...setting, ...patch });

  it("takes every hour of the day, a named zone and each of the four maximums", () => {
    expect([0, 9, 23].map((hour) => takes({ hour }))).toEqual([true, true, true]);
    expect(
      ["UTC", "Asia/Kolkata", "America/Sao_Paulo"].map((timezone) => takes({ timezone })),
    ).toEqual([true, true, true]);
    expect([1, 3, 5, 10].map((maxInsights) => takes({ maxInsights }))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  /** @scenario "A setting a schedule does not take is refused" */
  it.each([
    ["an hour of 24", { hour: 24 }],
    ["an hour below zero", { hour: -1 }],
    ["half an hour", { hour: 9.5 }],
    ["a zone no one knows", { timezone: "Mars/Olympus_Mons" }],
    ["an offset in place of a zone", { timezone: "+02:00" }],
    ["no zone", { timezone: "" }],
    ["a maximum of 4", { maxInsights: 4 }],
    ["a maximum of 0", { maxInsights: 0 }],
    ["a board of an unknown kind", { board: { kind: "saved-view", id: "view-1", name: "Mine" } }],
  ])("refuses %s", (_what, patch) => {
    expect(takes(patch)).toBe(false);
  });

  it("carries no person: the door names the caller, and a person that was sent is dropped", () => {
    const parsed = configureInsightDailyRunInputSchema.parse({ ...setting, userId: "user-2" });

    expect(parsed).not.toHaveProperty("userId");
  });

  it("reads a board's setting by the pointer's kind and id alone", () => {
    const scope = { projectId: "project-1", board: { kind: "template", id: "llm-costs" } };

    expect(insightBoardDailyRunScopeSchema.validate(scope)).toBe(true);
    expect(
      insightBoardDailyRunScopeSchema.validate({ ...scope, board: { ...scope.board, name: "x" } }),
    ).toBe(false);
  });
});

describe("given writing notes a person sends with their daily run's setting", () => {
  const setting = {
    projectId: "project-1",
    board: { kind: "dashboard", id: "dashboard-1", name: "Costs" },
    hour: 9,
    timezone: "Europe/Amsterdam",
    maxInsights: 3,
  };
  const notesOf = (instructions: unknown) =>
    configureInsightDailyRunInputSchema.parse({ ...setting, instructions }).instructions;

  /** @scenario "Notes longer than 500 characters are refused" */
  it("refuses 501 characters as too big, and takes 500", () => {
    const refused = configureInsightDailyRunInputSchema.safeParse({
      ...setting,
      instructions: "a".repeat(501),
    });

    expect(INSIGHT_RUN_INSTRUCTIONS_MAX).toBe(500);
    expect(refused.error?.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "too_big", path: ["instructions"] },
    ]);
    expect(notesOf("a".repeat(500))).toBe("a".repeat(500));
  });

  /** @scenario "Writing notes are trimmed, and blank notes are none" */
  it("keeps the notes trimmed, and reads blank notes as none", () => {
    expect(notesOf("  Shorter, in Dutch.  ")).toBe("Shorter, in Dutch.");
    expect(notesOf("   ")).toBeNull();
    expect(notesOf("")).toBeNull();
    expect(notesOf(null)).toBeNull();
  });

  it("reads a setting sent with no notes as before notes existed", () => {
    expect(configureInsightDailyRunInputSchema.parse(setting)).not.toHaveProperty("instructions");
  });

  it("keeps them plain text: line breaks stay, other control and format characters go", () => {
    expect(notesOf("Shorter.\nPlainer.\u0000\u200B")).toBe("Shorter.\nPlainer.");
  });
});

describe("given a setting and a run request stored before writing notes existed", () => {
  const schedule = { scheduleId: "schedule-1", userId: "user-1", board: REQUEST.board };

  /** @scenario "A setting or a request stored before notes existed still reads" */
  it("parses each with no upcast, as no notes", () => {
    const configured = { ...schedule, hour: 9, timezone: "Europe/Amsterdam", maxInsights: 3 };
    const requested = { ...schedule, requestId: "request-1", maxInsights: 3 };

    const readConfigured = insightScheduleConfiguredEventDataSchema.parse(configured);
    const readRequested = insightRunRequestedEventDataSchema.parse(requested);

    expect(readConfigured).toEqual(configured);
    expect(readConfigured.instructions ?? null).toBeNull();
    expect(readRequested).toEqual(requested);
    expect(readRequested.instructions ?? null).toBeNull();
  });

  it("parses one stored with notes, and one whose person cleared them", () => {
    const requested = { ...schedule, requestId: "request-1", maxInsights: 3 };

    expect(
      insightRunRequestedEventDataSchema.parse({ ...requested, instructions: "Shorter." }),
    ).toEqual({ ...requested, instructions: "Shorter." });
    expect(
      insightScheduleConfiguredEventDataSchema.parse({
        ...schedule,
        hour: 9,
        timezone: "UTC",
        maxInsights: 3,
        instructions: null,
      }).instructions,
    ).toBeNull();
  });
});
