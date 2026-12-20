import { describe, expect, it } from "vitest";

import { workflowPinChoicesOf, workflowPinCommitMessage } from "../evaluator-workflow-pin.rules.ts";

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

  describe("when the row is pinned but has no versions", () => {
    it("calls the row automatic", () => {
      expect(
        workflowPinChoicesOf({
          row: { workflowId: "workflow_a", workflowVersionId: "a_1" },
          versions: [],
        }),
      ).toEqual({ automaticVersionIds: [], automaticRow: true });
    });
  });
});
