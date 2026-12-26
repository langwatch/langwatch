/**
 * Which widgets a saved Data from the reader can't use refuses, and what their board shows.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { describe, expect, it } from "vitest";

import type { DataFromReading } from "../model/board-data-from.ts";
import { boardStage, heldQueryError, widgetRefusal } from "../model/widget-refusal.ts";

/** A widget with one query for each list, null naming no project. */
const widgetNaming = (...lists: (string[] | null)[]) => ({
  definition: {
    version: 1 as const,
    code: "",
    queries: lists.map((projects, index) => ({ name: `q${index}`, sql: "SELECT 1", projects })),
  },
});
const NAMED = widgetNaming(["ops"], ["shop"]);
const UNNAMED = widgetNaming(null);
const MIXED = widgetNaming(["ops"], null);
const UNREADABLE: DataFromReading = { kind: "unreadable" };

describe("widgetRefusal", () => {
  /** @scenario "A saved Data from I cannot read refuses only the widgets that use it" */
  it.each([
    ["runs a widget whose every query names its projects", NAMED, undefined],
    ["refuses one naming no project", UNNAMED, UNREADABLE],
    ["refuses one doing both, as a whole", MIXED, UNREADABLE],
    ["refuses one with no query yet", widgetNaming(), UNREADABLE],
  ])("%s", (_does, widget, refusal) => {
    expect(widgetRefusal({ reading: UNREADABLE, widget })).toEqual(refusal);
  });

  it("refuses nothing where the saved Data from can be read, or none was saved", () => {
    const reads: DataFromReading = {
      kind: "reads",
      reads: { projects: ["shop"], isEverything: false },
    };

    expect(widgetRefusal({ reading: reads, widget: UNNAMED })).toBeUndefined();
    expect(widgetRefusal({ reading: undefined, widget: UNNAMED })).toBeUndefined();
  });
});

describe("heldQueryError", () => {
  const WAITING: DataFromReading = { kind: "waiting" };

  /** @scenario "The editor never previews a project the widget would not read" */
  it("holds a query naming no project, and says why", () => {
    expect(heldQueryError({ reading: UNREADABLE, query: { projects: null } })).toMatchObject({
      title: "Not run",
      message:
        "It reads someone else's coding agents, which only they can read. Add a project to it to run it.",
    });
    expect(heldQueryError({ reading: WAITING, query: {} })?.title).toBe("Not run yet");
  });

  it("lets a query naming its projects run, and any where the board's data can be read", () => {
    const reads: DataFromReading = {
      kind: "reads",
      reads: { projects: ["shop"], isEverything: false },
    };

    expect(heldQueryError({ reading: UNREADABLE, query: { projects: ["ops"] } })).toBeUndefined();
    expect(heldQueryError({ reading: reads, query: {} })).toBeUndefined();
    expect(heldQueryError({ reading: undefined, query: {} })).toBeUndefined();
  });
});

describe("boardStage", () => {
  /** @scenario "A saved Data from I cannot read refuses only the widgets that use it" */
  it.each([
    [
      "some widgets refused: shows the board and says some are missing",
      [NAMED, UNNAMED],
      { showsWidgets: true, explains: UNREADABLE, isPartial: true },
    ],
    [
      "none refused: shows the board and says nothing",
      [NAMED],
      { showsWidgets: true, explains: undefined, isPartial: true },
    ],
    [
      "all refused: says why in their place",
      [UNNAMED, MIXED],
      { showsWidgets: false, explains: UNREADABLE, isPartial: false },
    ],
    [
      "no widget at all: says why",
      [],
      { showsWidgets: false, explains: UNREADABLE, isPartial: false },
    ],
    [
      "widgets still loading: says nothing yet",
      undefined,
      { showsWidgets: false, explains: undefined, isPartial: false },
    ],
  ])("with %s", (_state, widgets, stage) => {
    expect(boardStage({ reading: UNREADABLE, widgets })).toEqual(stage);
  });

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("keeps the combined project's notice for the whole board, named widgets included", () => {
    const aggregate: DataFromReading = { kind: "aggregate", name: "All shops" };

    expect(boardStage({ reading: aggregate, widgets: [NAMED] })).toEqual({
      showsWidgets: false,
      explains: aggregate,
      isPartial: false,
    });
  });
});
