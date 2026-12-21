import { describe, expect, it } from "vitest";

import { workflowPinChoicesOf, workflowPinCommitMessage } from "../evaluator-workflow-pin.rules.ts";

/** Each pin's number is its suffix: a_2 is version 2 of workflow_a. */
const pinNumbers = new Map(
  ["a_1", "a_2", "a_3", "b_1"].map((id) => [id, Number(id.split("_")[1])] as const),
);

const version = (
  number: number,
  workflowVersionId: string | null,
  commitMessage: string | null = null,
  workflowId = "workflow_a",
) => ({ id: `v${number}`, version: number, workflowId, workflowVersionId, commitMessage });

describe("which workflow pins a person chose", () => {
  describe("when every pin was written without the pin message", () => {
    it("calls every pin and the row automatic", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [version(1, "a_1"), version(2, "a_1")],
        }),
      ).toEqual({ automaticVersionIds: ["v1", "v2"], automaticRow: true });
    });
  });

  describe("when a version wrote the pin message", () => {
    it("keeps that pin, and later versions holding it, as chosen", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_2" },
          versions: [
            version(3, "a_2", "Renamed"),
            version(1, "a_1"),
            version(2, "a_2", workflowPinCommitMessage("2")),
          ],
        }),
      ).toEqual({ automaticVersionIds: ["v1"], automaticRow: false });
    });

    it("calls a later pin on another workflow automatic", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_b", workflowVersionId: "b_1" },
          versions: [
            version(1, "a_1", workflowPinCommitMessage("1")),
            version(2, "b_1", null, "workflow_b"),
          ],
        }),
      ).toEqual({ automaticVersionIds: ["v2"], automaticRow: true });
    });

    it("forgets the choice once a version unpins", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [
            version(1, "a_1", workflowPinCommitMessage("1")),
            version(2, null),
            version(3, "a_1"),
          ],
        }),
      ).toEqual({ automaticVersionIds: ["v3"], automaticRow: true });
    });
  });

  describe("when the previous release wrote its version message", () => {
    /** @scenario "The upgrade step unpins an evaluator kept up to date with the previous release's Use version" */
    it("calls a move from one pin to the next automatic", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_2" },
          versions: [version(1, "a_1"), version(2, "a_2", "Runs workflow version 2")],
        }),
      ).toEqual({ automaticVersionIds: ["v1", "v2"], automaticRow: true });
    });

    /** @scenario "The upgrade step keeps a pin set with the previous release's Pin version" */
    it("keeps a pin it set on a version that held none", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [version(1, null), version(2, "a_1", "Runs workflow version 1")],
        }),
      ).toEqual({ automaticVersionIds: [], automaticRow: false });
    });
    /** @scenario "The upgrade step keeps a Pin version whose earlier versions the previous release's step pinned later" */
    it("keeps a pin it set when the version before was pinned to the same version afterwards", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [version(1, "a_1"), version(2, "a_1", "Runs workflow version 1")],
        }),
      ).toEqual({ automaticVersionIds: ["v1"], automaticRow: false });
    });

    /** @scenario "The upgrade step keeps a chosen pin moved with the previous release's Use version" */
    it("keeps a chosen pin moved to the next version as chosen", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_2" },
          versions: [
            version(1, null),
            version(2, "a_1", "Runs workflow version 1"),
            version(3, "a_2", "Runs workflow version 2"),
          ],
        }),
      ).toEqual({ automaticVersionIds: [], automaticRow: false });
    });

    /** @scenario "The upgrade step keeps a pin chosen in this release and moved after a rollback" */
    it("keeps a pin this release chose, moved with the previous release's message", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_2" },
          versions: [
            version(1, "a_1"),
            version(2, "a_1", workflowPinCommitMessage("1")),
            version(3, "a_2", "Runs workflow version 2"),
          ],
        }),
      ).toEqual({ automaticVersionIds: ["v1"], automaticRow: false });
    });

    /** @scenario "The upgrade step keeps a pin whose history does not prove a Use version move" */
    it("keeps a pin whose earlier version was pinned later to a newer version", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [version(1, "a_2"), version(2, "a_1", "Runs workflow version 1")],
        }),
      ).toEqual({ automaticVersionIds: ["v1"], automaticRow: false });
    });

    it("keeps a pin when the earlier pin's number is not known", () => {
      expect(
        workflowPinChoicesOf({
          row: { workflowId: "workflow_a", workflowVersionId: "a_2" },
          versions: [version(1, "a_1"), version(2, "a_2", "Runs workflow version 2")],
        }),
      ).toEqual({ automaticVersionIds: ["v1"], automaticRow: false });
    });

    it("keeps the previous release's message on another workflow as chosen", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_b", workflowVersionId: "b_1" },
          versions: [
            version(1, "a_1", workflowPinCommitMessage("1")),
            version(2, "b_1", "Runs workflow version 1", "workflow_b"),
          ],
        }),
      ).toEqual({ automaticVersionIds: [], automaticRow: false });
    });
  });

  describe("when the row is pinned but has no versions", () => {
    it("calls the row automatic", () => {
      expect(
        workflowPinChoicesOf({
          pinNumbers,
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [],
        }),
      ).toEqual({ automaticVersionIds: [], automaticRow: true });
    });
  });
});
