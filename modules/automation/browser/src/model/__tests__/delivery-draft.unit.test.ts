import {
  automationBrowserConfig,
  publicAllowsInsecureLocalUrls,
  type AutomationServerConfig,
} from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import {
  actionParamsOf,
  buildTestFireInput,
  deliverySummary,
  defaultDeliveryFor,
  deriveDeliveryIssue,
  keptOnDatasetChange,
  parseDeliveryDraft,
  parseMembers,
} from "../delivery-draft.ts";
import { DEFAULT_VALUE_RULE } from "../statement-trigger-draft.ts";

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
    ).toBe("The webhook URL must use https.");
    expect(
      deriveDeliveryIssue({ draft: { action: "SEND_WEBHOOK", url: " " }, slackConnections: [] }),
    ).toBe("Add an https webhook URL.");
  });

  /** @scenario "The webhook URL check follows the server's local URL switch" */
  it("lets a local http URL through only when the page's config carries the switch", async () => {
    const pageConfig = async (allowInsecureLocalUrls: boolean) => ({
      automation: await automationBrowserConfig.project(
        { allowInsecureLocalUrls } as AutomationServerConfig,
        undefined,
      ),
    });
    const issueWith = (allowsInsecureLocalUrls: boolean) =>
      deriveDeliveryIssue({
        draft: { action: "SEND_WEBHOOK", url: "http://localhost:9557/hook" },
        slackConnections: [],
        allowsInsecureLocalUrls,
      });

    const on = publicAllowsInsecureLocalUrls(await pageConfig(true));
    const off = publicAllowsInsecureLocalUrls(await pageConfig(false));
    expect(on).toBe(true);
    expect(issueWith(on)).toBeUndefined();
    expect(issueWith(off)).toBe("The webhook URL must use https.");
    expect(publicAllowsInsecureLocalUrls({})).toBe(false);
  });

  /** @scenario "A webhook URL the save would refuse is caught by the editor" */
  it("refuses a webhook URL the save would refuse, as the save words it", () => {
    expect(
      deriveDeliveryIssue({
        draft: { action: "SEND_WEBHOOK", url: "https://hooks.example.com:8443/in" },
        slackConnections: [],
      }),
    ).toBe("Only the default https port (443) is allowed.");
    expect(
      deriveDeliveryIssue({
        draft: { action: "SEND_WEBHOOK", url: "https://hooks.example.com/in" },
        slackConnections: [],
      }),
    ).toBeUndefined();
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

  /** @scenario "A value alert's test message is the alert, not an example trace" */
  it("sends a value alert's test as the alert with its threshold and window", () => {
    const base = {
      draft: { action: "SEND_EMAIL", members: ["a@acme.com"] },
      projectId: "p",
      name: "Error rate",
    } as const;
    const rule = { ...DEFAULT_VALUE_RULE, operator: "lt", threshold: 0.9, timePeriod: 60 } as const;

    expect(buildTestFireInput({ ...base, rule })?.graphAlert).toMatchObject({
      graphName: "Error rate",
      operator: "lt",
      threshold: 0.9,
      timePeriodMinutes: 60,
    });
    expect(buildTestFireInput(base)?.graphAlert).toBeNull();
  });

  /** @scenario "Editing an automation keeps the settings its controls do not draw" */
  it("saves a webhook's method, headers and body and a dataset's mapping as read", () => {
    const webhook = parseDeliveryDraft({
      action: "SEND_WEBHOOK",
      actionParams: {
        url: "https://hook.acme.com",
        method: "PUT",
        headers: { Authorization: "__kept__" },
        bodyTemplate: "{{trace_id}}",
      },
    });
    expect(webhook && actionParamsOf(webhook)).toEqual({
      url: "https://hook.acme.com",
      method: "PUT",
      headers: { Authorization: "__kept__" },
      bodyTemplate: "{{trace_id}}",
    });
    const mapping = { mapping: { input: { source: "input" } }, expansions: [] };
    const dataset = parseDeliveryDraft({
      action: "ADD_TO_DATASET",
      actionParams: { datasetId: "ds-1", datasetMapping: mapping },
    });
    expect(dataset && actionParamsOf(dataset)).toEqual({
      datasetId: "ds-1",
      datasetMapping: mapping,
    });
  });

  /** @scenario "A test fire repeats the webhook's stored method, headers and body" */
  it("sends a stored webhook's method, kept headers and body in the test fire", () => {
    const draft = parseDeliveryDraft({
      action: "SEND_WEBHOOK",
      actionParams: {
        url: "https://hook.acme.com",
        method: "PUT",
        headers: { Authorization: "__kept__" },
        bodyTemplate: "{{trace_id}}",
      },
    });
    const input = draft && buildTestFireInput({ draft, projectId: "p", name: "n" });
    expect(input?.webhookDestination).toEqual({
      url: "https://hook.acme.com",
      method: "PUT",
      headers: { Authorization: "__kept__" },
      bodyTemplate: "{{trace_id}}",
      contentType: "application/json",
    });
  });

  /** @scenario "A batch alert's example names the batch, not a rolling window" */
  it("tests a batch alert with the batch's metric, percent and window", () => {
    const input = buildTestFireInput({
      draft: { action: "SEND_EMAIL", members: ["a@acme.com"] },
      projectId: "p",
      name: "Pass rate",
      rule: {
        ...DEFAULT_VALUE_RULE,
        operator: "lt",
        threshold: 0.9,
        batch: { metric: "pass_rate" },
      },
    });
    expect(input?.graphAlert).toEqual({
      graphName: "Pass rate",
      metricLabel: "batch pass rate (%)",
      operator: "lt",
      threshold: 90,
      periodLabel: "latest batch",
    });
  });

  /** @scenario "Picking another dataset keeps its sample rate and drops the old mapping" */
  it("keeps the sample rate and drops the mapping when another dataset is picked", () => {
    const kept = { sampleRate: 0.1, datasetMapping: { mapping: {} } };
    expect(keptOnDatasetChange({ kept, from: "ds-1", to: "ds-2" })).toEqual({ sampleRate: 0.1 });
    expect(keptOnDatasetChange({ kept, from: "ds-1", to: "ds-1" })).toBe(kept);
    expect(
      keptOnDatasetChange({ kept: { datasetMapping: {} }, from: "ds-1", to: "ds-2" }),
    ).toBeUndefined();
  });

  /** @scenario "Email cannot be picked when the installation cannot send email" */
  it("refuses email and starts a new alert on a webhook without a mail provider", () => {
    const draft = { action: "SEND_EMAIL" as const, members: ["a@acme.com"] };
    expect(deriveDeliveryIssue({ draft, slackConnections: [], canEmail: false })).toMatch(/Email/);
    expect(defaultDeliveryFor({ email: "a@acme.com", canEmail: false })).toEqual({
      action: "SEND_WEBHOOK",
      url: "",
    });
  });
});
