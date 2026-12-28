/**
 * @vitest-environment jsdom
 *
 * What Langy proposed, held in the tab between Describe it and the editor.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { EvaluatorProposal } from "@langwatch/evaluator-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

const PROPOSAL: EvaluatorProposal = {
  name: "Made up opening hours",
  question: "Did the agent give opening hours the store does not have?",
  level: "trace",
  query: "SELECT TraceId, CapturedOutput AS output FROM traces",
  judge: {
    engine: "decision",
    resultType: "pass_fail",
    prompt: "Read {{output}}. Answer true if the hours are made up.",
    failOn: ["true"],
  },
};

/** The module as a page load finds it: nothing held in memory yet. */
async function freshPage() {
  vi.resetModules();
  return import("../evaluation-proposal-handoff.ts");
}

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("the proposal handoff", () => {
  it("still holds the proposal after a reload of the tab", async () => {
    const id = (await freshPage()).holdProposal(PROPOSAL);

    expect((await freshPage()).heldProposalOf(id)).toEqual(PROPOSAL);
  });

  it("hands the proposal over in the same page when session storage is refused", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("refused");
    });
    const page = await freshPage();

    expect(page.heldProposalOf(page.holdProposal(PROPOSAL))).toEqual(PROPOSAL);
  });

  it("still holds a description after a reload of the tab, for its own project only", async () => {
    const draft = { id: "draft1", projectId: "proj-1" };
    (await freshPage()).holdDescription({ ...draft, words: "made up hours" });

    const reloaded = await freshPage();
    expect(reloaded.heldDescriptionOf(draft)).toBe("made up hours");
    expect(reloaded.heldDescriptionOf({ ...draft, projectId: "proj-2" })).toBe("");
  });

  it("answers nothing for an id it does not hold or a value that is no proposal", async () => {
    const page = await freshPage();
    sessionStorage.setItem("langwatch:evaluation-proposal:broken", '{"name":""}');

    expect(page.heldProposalOf("elsewhere")).toBeUndefined();
    expect(page.heldProposalOf("broken")).toBeUndefined();
  });
});
