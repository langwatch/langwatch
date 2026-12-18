import { describe, expect, it } from "vitest";

import {
  actionParamsOf,
  buildTestFireInput,
  deliverySummary,
  deriveDeliveryIssue,
  parseDeliveryDraft,
  parseMembers,
} from "../delivery-draft.ts";

const slack = [
  { id: "hook-1", name: "#alerts", kind: "WEBHOOK" },
  { id: "bot-1", name: "Acme bot", kind: "BOT" },
];

describe("delivery draft", () => {
  it("round-trips each action through its saved params", () => {
    const drafts = [
      { action: "SEND_EMAIL" as const, members: ["a@acme.com"] },
      { action: "SEND_SLACK_MESSAGE" as const, slackIntegrationId: "bot-1", slackChannelId: "C1" },
      { action: "SEND_WEBHOOK" as const, url: "https://hook.acme.com" },
      { action: "ADD_TO_DATASET" as const, datasetId: "ds-1" },
    ];
    for (const draft of drafts) {
      expect(
        parseDeliveryDraft({ action: draft.action, actionParams: actionParamsOf(draft) }),
      ).toEqual(draft);
    }
  });

  it("reads an action it does not write as undefined", () => {
    expect(
      parseDeliveryDraft({ action: "ADD_ANNOTATION_QUEUE", actionParams: {} }),
    ).toBeUndefined();
  });

  it("asks for a channel only for a bot connection", () => {
    const base = { action: "SEND_SLACK_MESSAGE" as const, slackChannelId: "" };
    expect(
      deriveDeliveryIssue({
        draft: { ...base, slackIntegrationId: "hook-1" },
        slackConnections: slack,
      }),
    ).toBeUndefined();
    expect(
      deriveDeliveryIssue({
        draft: { ...base, slackIntegrationId: "bot-1" },
        slackConnections: slack,
      }),
    ).toBe("Add the Slack channel ID.");
  });

  it("refuses an empty email list and a plain http webhook", () => {
    expect(
      deriveDeliveryIssue({ draft: { action: "SEND_EMAIL", members: [] }, slackConnections: [] }),
    ).toBe("Add an email address.");
    expect(
      deriveDeliveryIssue({
        draft: { action: "SEND_WEBHOOK", url: "http://x" },
        slackConnections: [],
      }),
    ).toBe("Add an https webhook URL.");
  });

  it("summarises where it goes", () => {
    expect(
      deliverySummary({
        draft: { action: "ADD_TO_DATASET", datasetId: "ds-1" },
        slackConnections: [],
        datasets: [{ id: "ds-1", name: "Failures" }],
      }),
    ).toBe("Failures");
    expect(
      deliverySummary({
        draft: { action: "SEND_SLACK_MESSAGE", slackIntegrationId: "hook-1", slackChannelId: "" },
        slackConnections: slack,
        datasets: [],
      }),
    ).toBe("#alerts");
  });

  it("splits typed addresses on commas and spaces", () => {
    expect(parseMembers(" a@acme.com, b@acme.com;c@acme.com ")).toEqual([
      "a@acme.com",
      "b@acme.com",
      "c@acme.com",
    ]);
  });

  it("builds a test fire only for a notify action", () => {
    expect(
      buildTestFireInput({
        draft: { action: "ADD_TO_DATASET", datasetId: "d" },
        projectId: "p",
        name: "n",
      }),
    ).toBeUndefined();
    expect(
      buildTestFireInput({
        draft: { action: "SEND_WEBHOOK", url: "https://h" },
        projectId: "p",
        name: "n",
      }),
    ).toMatchObject({
      channel: "webhook",
      webhookDestination: { url: "https://h", method: "POST" },
    });
  });
});
