/**
 * @see modules/automation/specs/alert-failure-visibility.feature
 * What the log keeps of a value alert Slack refused, through Slack's own client and the
 * application's logger.
 */
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { createLoggerFactory } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OneProject,
  TestDispatchErrors,
} from "../../../../__tests__/fixtures/graph-activity.fixture.ts";
import { createTestSlackDestinations } from "../../../../__tests__/testing.ts";
import {
  AutomationGraphNotifier,
  type GraphAlertDispatchResult,
} from "../../../../channels/automation-graph-alert.channel.ts";
import { SlackWebhookClientChannel } from "../../../../channels/slack/slack.webhook-client.channel.ts";
import { SlackWebhookDeliveryChannel } from "../../../../channels/slack/slack.webhook-delivery.channel.ts";
import { MemoryAutomationStore } from "../../../../repositories/memory/memory.automation.store.ts";
import { MemoryValueAlertIncidentRepository } from "../../../../repositories/memory/memory.value-alert-incident.repository.ts";
import { batchTrigger } from "../../../batch-alert/services/__tests__/batch-alert.fixture.ts";
import { ValueAlertDeliveryService } from "../value-alert-delivery.service.ts";

const NOW = Temporal.Instant.from("2026-12-19T12:00:00Z");
const ALERT_TEXT = "zq7marka";
const WEBHOOK_PATH = "/services/T000/B000/zq7markb";

/** Posts one message through Slack's webhook client, to the server standing in for Slack. */
class SlackNotifier extends AutomationGraphNotifier {
  constructor(private readonly webhookBase: string) {
    super();
  }

  async dispatch(): Promise<GraphAlertDispatchResult> {
    const client = SlackWebhookClientChannel.create({ webhookBase: this.webhookBase });
    await SlackWebhookDeliveryChannel.create((webhook) => ({
      send: (payload) => client.send({ webhook, payload }),
    })).deliverRendered({
      triggerWebhook: `https://hooks.slack.com${WEBHOOK_PATH}`,
      triggerName: `Alert ${ALERT_TEXT}`,
      payload: { text: ALERT_TEXT },
    });
    return { channel: "slack", didSend: true, missingVariables: [], renderErrors: [] };
  }
}

describe("a value alert Slack refuses", () => {
  let slack: Server;
  let received: { path: string | undefined; body: string }[];

  beforeEach(async () => {
    received = [];
    slack = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        received.push({ path: request.url, body });
        response.writeHead(404).end("no_service");
      });
    }).listen(0, "127.0.0.1");
    await once(slack, "listening");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    slack.close();
    await once(slack, "close");
  });

  /** @scenario "The log of a failed Slack send holds neither the alert nor the webhook address" */
  it("logs the status and the codes, never the alert's text or the webhook address", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const { port } = slack.address() as AddressInfo;
    const service = ValueAlertDeliveryService.create({
      incidents: MemoryValueAlertIncidentRepository.create(MemoryAutomationStore.create()),
      projects: new OneProject(),
      notifier: new SlackNotifier(`http://127.0.0.1:${port}`),
      slackDestinations: createTestSlackDestinations(),
      dispatchErrors: new TestDispatchErrors(),
      logger: createLoggerFactory({ environment: "test", level: "info" }).createLogger("test"),
      baseHost: "http://automation.test",
    });

    const outcome = await service.fire({
      trigger: batchTrigger(),
      groupKey: "",
      metricLabel: "Failure rate",
      rule: { operator: "gt", threshold: 0.2 },
      timePeriodMinutes: 60,
      value: 0.5,
      window: { start: NOW.subtract({ minutes: 60 }), end: NOW },
      now: NOW,
    });
    const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");

    expect(outcome).toBe("not_delivered");
    expect(received).toEqual([
      { path: WEBHOOK_PATH, body: expect.stringContaining(ALERT_TEXT) as string },
    ]);
    expect(line).toContain("value alert notification failed");
    expect(line).toContain("slack_webhook_http_error");
    expect(line).toContain("404");
    expect(line).not.toContain(ALERT_TEXT);
    expect(line).not.toContain("zq7markb");
  });
});
