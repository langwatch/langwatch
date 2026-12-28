import { TriggerAction, type SavedTriggerRow } from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import labelClient from "../ui/sections/label.client.tsx";

function rowWith(actionParams: unknown): SavedTriggerRow {
  return {
    id: "tr_label",
    name: "Label refund fails",
    alertType: null,
    action: TriggerAction.ADD_LABEL,
    actionParams,
    emailSubjectTemplate: null,
    emailBodyTemplate: null,
    slackTemplate: null,
    slackTemplateType: null,
  };
}

describe("the Add a label client in the automation drawer", () => {
  it("is incomplete until the label has a name", () => {
    expect(labelClient.isComplete({ label: "  ", removeOnPass: true })).toBe(false);
    expect(labelClient.isComplete({ label: "needs-review", removeOnPass: true })).toBe(true);
  });

  it("reads a saved label back and writes it trimmed", () => {
    const slice = labelClient.fromTriggerRow(
      rowWith({ label: "needs-review", removeOnPass: false }),
    );

    expect(slice).toEqual({ label: "needs-review", removeOnPass: false });
    expect(labelClient.toActionParams({ ...slice, label: " needs-review " })).toEqual({
      label: "needs-review",
      removeOnPass: false,
    });
  });

  it("starts empty, taking the label off on a pass", () => {
    expect(labelClient.fromTriggerRow(rowWith({}))).toEqual({ label: "", removeOnPass: true });
  });
});
