/**
 * @vitest-environment node
 * What an alert may quote from a trace, on each channel it leaves by.
 * Spec: modules/automation/specs/notifications-content-setting.feature
 */
import type { TriggerSummary } from "@langwatch/automation-contract";
import { describe, expect, it, vi } from "vitest";

import { REDACTED } from "../../__tests__/fixtures/content-restriction.fixture.ts";
import {
  createSettlementFixture,
  settlementContext,
  settlementSummary,
  settlementTrace,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import { AutomationTraceRecordUnavailableError } from "../../repositories/automation-settlement-read.repository.ts";

const SLACK_WEBHOOK = "https://hooks.slack.com/services/T1/B1/secret";
const QUOTE =
  "{% for m in matches %}{{ m.trace.input }} / {{ m.trace.output }} / {{ m.trace.metadata.environment }};{% endfor %}";
const NO_TEMPLATES: TriggerSummary["templates"] = {
  slackTemplateType: null,
  slackTemplate: null,
  emailSubjectTemplate: null,
  emailBodyTemplate: null,
};
const EMAIL = { members: ["ops@example.com"] };

const WEBHOOK_TRIGGER = settlementTrigger("SEND_WEBHOOK", {
  actionParams: {
    url: "https://example.com/hook",
    method: "POST",
    contentType: "text/plain",
    bodyTemplate: QUOTE,
  },
});

const CHANNELS: { channel: string; trigger: TriggerSummary }[] = [
  {
    channel: "the default email",
    trigger: settlementTrigger("SEND_EMAIL", { actionParams: EMAIL }),
  },
  {
    channel: "an email from a custom template",
    trigger: settlementTrigger("SEND_EMAIL", {
      actionParams: EMAIL,
      templates: { ...NO_TEMPLATES, emailSubjectTemplate: QUOTE, emailBodyTemplate: QUOTE },
    }),
  },
  {
    channel: "the default Slack webhook message",
    trigger: settlementTrigger("SEND_SLACK_MESSAGE", {
      actionParams: { slackWebhook: SLACK_WEBHOOK },
    }),
  },
  {
    channel: "a Slack webhook message from a custom template",
    trigger: settlementTrigger("SEND_SLACK_MESSAGE", {
      actionParams: { slackWebhook: SLACK_WEBHOOK },
      templates: { ...NO_TEMPLATES, slackTemplateType: "string", slackTemplate: QUOTE },
    }),
  },
  {
    channel: "a Slack bot message",
    trigger: settlementTrigger("SEND_SLACK_MESSAGE", {
      actionParams: { slackDelivery: "bot", slackBotToken: "xoxb-test", slackChannelId: "C1" },
    }),
  },
  { channel: "a webhook", trigger: WEBHOOK_TRIGGER },
];

const SLACK_DEFAULT_TRIGGER = settlementTrigger("SEND_SLACK_MESSAGE", {
  actionParams: { slackWebhook: SLACK_WEBHOOK },
});

/** Gives the matching trace a tracked event, which the default Slack message prints. */
function withTrackedEvent({ traces }: ReturnType<typeof createSettlementFixture>) {
  traces.records.set("trace-1", {
    ...settlementTrace("trace-1"),
    events: [
      {
        event_id: "event-1",
        event_type: "thumbs_up_down",
        project_id: "project-1",
        metrics: { vote: -1 },
        event_details: { feedback: "my card is 4242" },
        trace_id: "trace-1",
        timestamps: { started_at: 100, inserted_at: 100, updated_at: 100 },
      },
    ],
  });
}

/** Settles matches of one automation; `sent` is everything handed to delivery, as text. */
async function settle({
  trigger,
  restricted,
  traceIds = ["trace-1"],
  arrange,
}: {
  trigger: TriggerSummary;
  restricted: boolean;
  traceIds?: string[];
  arrange?: (fixture: ReturnType<typeof createSettlementFixture>) => void;
}) {
  const fixture = createSettlementFixture(trigger);
  fixture.traces.restricted = restricted;
  arrange?.(fixture);
  await fixture.service.notifyDigest(
    { triggerId: "trigger-1", traceIds, boundary: 1_000 },
    settlementContext(),
  );
  const { legacyEmails, emails, slackWebhooks, legacySlackWebhooks, slackBots, webhooks } =
    fixture.delivery;
  const deliveries = [
    ...legacyEmails,
    ...emails,
    ...slackWebhooks,
    ...legacySlackWebhooks,
    ...slackBots,
    ...webhooks,
  ];
  return { fixture, deliveries, sent: JSON.stringify(deliveries) };
}

describe("the trace text a notification quotes", () => {
  describe("given a project that restricts trace input and output", () => {
    /** @scenario "Every notification channel hides the input and output the project restricts" */
    it("sends each channel's message with the text redacted", async () => {
      for (const { channel, trigger } of CHANNELS) {
        const { deliveries, sent } = await settle({ trigger, restricted: true });

        expect(deliveries, channel).toHaveLength(1);
        expect(sent, channel).not.toContain("input:trace-1");
        expect(sent, channel).not.toContain("output:trace-1");
        expect(sent, channel).toContain(REDACTED);
      }
    });

    /** @scenario "Metadata stays in a message when only the input or the output is restricted" */
    it("shows the metadata a template quotes", async () => {
      const { fixture } = await settle({ trigger: WEBHOOK_TRIGGER, restricted: true });

      expect(fixture.delivery.webhooks[0]?.body).toBe(`${REDACTED} / ${REDACTED} / test;`);
    });

    /** @scenario "The default Slack message hides the event details the project restricts" */
    it("sends the default Slack message with the event details redacted", async () => {
      const { deliveries, sent } = await settle({
        trigger: SLACK_DEFAULT_TRIGGER,
        restricted: true,
        arrange: withTrackedEvent,
      });

      expect(deliveries).toHaveLength(1);
      expect(sent).toContain("thumbs_up_down");
      expect(sent).not.toContain("my card is 4242");
    });

    /** @scenario "Every match in a digest is hidden" */
    it("redacts each match of a digest", async () => {
      const { fixture } = await settle({
        trigger: WEBHOOK_TRIGGER,
        restricted: true,
        traceIds: ["trace-1", "trace-2"],
      });

      const line = `${REDACTED} / ${REDACTED} / test;`;
      expect(fixture.delivery.webhooks.map(({ body }) => body)).toEqual([`${line}${line}`]);
    });

    /** @scenario "An alert on restricted content still fires" */
    it("checks the condition on the stored content and records the send", async () => {
      const confirms = vi.fn(async () => true);
      const { fixture, deliveries } = await settle({
        trigger: WEBHOOK_TRIGGER,
        restricted: true,
        arrange: ({ confirmation }) => {
          confirmation.confirms = confirms;
        },
      });

      expect(confirms).toHaveBeenCalledWith(
        expect.objectContaining({
          foldState: expect.objectContaining({ computedInput: "input:trace-1" }),
        }),
      );
      expect(deliveries).toHaveLength(1);
      expect(fixture.automation.claims).toEqual([
        { triggerId: "trigger-1", traceId: "trace-1", projectId: "project-1" },
      ]);
      expect(fixture.automation.lastRuns).toHaveLength(1);
    });

    /** @scenario "A trace whose full record cannot be read stays hidden" */
    it("redacts the text when only the settled summary could be read", async () => {
      const { deliveries, sent } = await settle({
        trigger: WEBHOOK_TRIGGER,
        restricted: true,
        arrange: ({ traces }) =>
          traces.recordErrors.set(
            "trace-1",
            new AutomationTraceRecordUnavailableError("no full-record read composed"),
          ),
      });

      expect(deliveries).toHaveLength(1);
      expect(sent).not.toContain("input:trace-1");
      expect(sent).not.toContain("output:trace-1");
    });
  });

  describe("given a project that restricts tool calls", () => {
    const MESSAGES = [
      { role: "assistant", tool_calls: [{ function: { name: "lookup", arguments: "NL91" } }] },
      { role: "tool", content: "balance: 12 euros\nowner: Ann Smith" },
      { role: "tool", content: "4417" },
      { role: "assistant", content: "All is well." },
    ];
    const HIDDEN_TEXTS = ["NL91", "12 euros", "Ann Smith", "4417", "my card is 4242", "vault-9"];

    /** @scenario "Every notification channel hides the whole text when tool calls are restricted" */
    it("sends each channel's message with input, output and custom metadata redacted", async () => {
      const computedOutput = MESSAGES.map((message) => JSON.stringify(message)).join("\n");
      for (const { channel, trigger } of CHANNELS) {
        const { deliveries, sent } = await settle({
          trigger,
          restricted: false,
          arrange: (fixture) => {
            withTrackedEvent(fixture);
            const { records, summaries } = fixture.traces;
            const trace = records.get("trace-1") ?? settlementTrace("trace-1");
            records.set("trace-1", { ...trace, metadata: { environment: "vault-9" } });
            summaries.set(
              "trace-1",
              settlementSummary("trace-1", { computedInput: computedOutput, computedOutput }),
            );
            fixture.traces.hidesTools = true;
          },
        });

        expect(deliveries, channel).toHaveLength(1);
        expect(sent, channel).toContain(REDACTED);
        for (const text of HIDDEN_TEXTS) expect(sent, channel).not.toContain(text);
      }
    });
  });

  describe("given a trace with a step, an error and an evaluation", () => {
    /** @scenario "A message is written without the trace's steps, errors and evaluations" */
    it("hands none of them over for the message", async () => {
      const { deliveries, sent } = await settle({
        trigger: SLACK_DEFAULT_TRIGGER,
        restricted: false,
        arrange: ({ traces }) => {
          const trace = settlementTrace("trace-1");
          traces.records.set("trace-1", {
            ...trace,
            spans: trace.spans.map((span) => ({
              ...span,
              output: { type: "text", value: "step says 4417" },
            })),
            error: { has_error: true, message: "failed on 4417", stacktrace: [] },
            evaluations: [{ name: "check", details: "quotes 4417" }],
          });
        },
      });

      expect(deliveries).toHaveLength(1);
      expect(sent).not.toContain("4417");
    });
  });

  describe("given a project that restricts nothing", () => {
    /** @scenario "A project that restricts nothing gets the same notification as before" */
    it("sends each channel's message with the stored text", async () => {
      for (const { channel, trigger } of CHANNELS) {
        const { deliveries, sent } = await settle({ trigger, restricted: false });

        expect(deliveries, channel).toHaveLength(1);
        expect(sent, channel).toContain("input:trace-1");
        expect(sent, channel).toContain("output:trace-1");
        expect(sent, channel).not.toContain(REDACTED);
      }
    });

    it("sends the default Slack message with the stored event details", async () => {
      const { sent } = await settle({
        trigger: SLACK_DEFAULT_TRIGGER,
        restricted: false,
        arrange: withTrackedEvent,
      });

      expect(sent).toContain("my card is 4242");
    });

    it("renders the body exactly as the template and the stored trace make it", async () => {
      const { fixture } = await settle({ trigger: WEBHOOK_TRIGGER, restricted: false });

      expect(fixture.delivery.webhooks[0]?.body).toBe("input:trace-1 / output:trace-1 / test;");
    });

    it("renders a trace that stored no input or output as empty text", async () => {
      const { fixture } = await settle({
        trigger: WEBHOOK_TRIGGER,
        restricted: false,
        arrange: ({ traces }) =>
          traces.summaries.set(
            "trace-1",
            settlementSummary("trace-1", { computedInput: null, computedOutput: null }),
          ),
      });

      expect(fixture.delivery.webhooks[0]?.body).toBe(" /  / test;");
    });
  });
});
