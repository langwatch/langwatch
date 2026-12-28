/**
 * @vitest-environment node
 * What a match is delivered as, against what the query editor previewed and tested.
 * @see modules/automation/specs/trigger-match-preview.feature
 */
import {
  buildTemplateContext,
  defaultsForSourceKind,
  renderTriggerSlack,
  renderWebhookBody,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { describe, expect, it } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import type { AutomationTestFire } from "../../channels/automation-test-fire.channel.ts";
import { AutomationTemplateService } from "../automation-template.service.ts";

const BASE_HOST = "https://app.example.com";
const EMAIL = { action: "SEND_EMAIL", actionParams: { members: ["ada@acme.com"] } } as const;
const SLACK = {
  action: "SEND_SLACK_MESSAGE",
  actionParams: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
} as const;
const WEBHOOK = {
  action: "SEND_WEBHOOK",
  actionParams: { url: "https://acme.com/hook", method: "POST" },
} as const;
const QUERY = { query: "SELECT TraceId FROM traces WHERE TotalCost > 1", queryMigration: null };
const MIGRATED = {
  query: QUERY.query,
  queryMigration: {
    version: 1,
    status: "adopted",
    reason: null,
    field: null,
    checkedAt: 0,
    source: "{}",
  },
} satisfies Pick<TriggerSummary, "query" | "queryMigration">;

type Delivery = Pick<TriggerSummary, "action" | "actionParams">;

/** Delivers one match of an automation and answers what each sender was given. */
async function deliver({
  delivery,
  condition,
  message = "",
}: {
  delivery: Delivery;
  condition: Pick<TriggerSummary, "query" | "queryMigration">;
  message?: string;
}) {
  const fixture = createSettlementFixture(
    settlementTrigger(delivery.action, {
      actionParams: delivery.actionParams,
      message,
      ...condition,
    }),
  );
  await fixture.service.notifyDigest(
    { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 },
    settlementContext(),
  );
  const project = await fixture.projects.findById("project-1");
  const summary = await fixture.traces.findSummary({ traceId: "trace-1" });
  if (!project || !summary) throw new Error("the fixture has the project and the trace");
  const match = {
    traceId: "trace-1",
    input: summary.computedInput ?? "",
    output: summary.computedOutput ?? "",
  };
  return { sent: fixture.delivery, project, match };
}

/** The email the editor previews for the same match. */
function previewEmail({ project, match }: Awaited<ReturnType<typeof deliver>>) {
  const refuse = async (): Promise<never> => {
    throw new Error("a preview never delivers");
  };
  const channel: AutomationTestFire = {
    sendEmail: refuse,
    sendSlack: refuse,
    sendSlackBot: refuse,
    sendWebhook: refuse,
  };
  return AutomationTemplateService.create({ baseHost: BASE_HOST, delivery: channel }).previewEmail({
    trigger: { name: "Settlement test", alertType: "WARNING" },
    project,
    draft: {},
    graphAlert: null,
    report: null,
    matches: [match],
  });
}

/** The context the editor renders a Slack message or a webhook body with. */
function previewContext({ project, match }: Awaited<ReturnType<typeof deliver>>) {
  return buildTemplateContext({
    trigger: { id: "trigger-1", name: "Settlement test", alertType: "WARNING" },
    project,
    baseHost: BASE_HOST,
    matches: [match],
  });
}

describe("a match delivered without a template of its own", () => {
  describe("given an automation made in the query editor", () => {
    /** @scenario "A query automation delivers the message its preview showed" */
    it("emails what the preview showed", async () => {
      const delivered = await deliver({ delivery: EMAIL, condition: QUERY });
      const preview = await previewEmail(delivered);

      expect(delivered.sent.legacyEmails).toEqual([]);
      expect(delivered.sent.emails).toEqual([
        expect.objectContaining({
          subject: preview.subject,
          html: preview.html.replace("automationId=preview&", "automationId=trigger-1&"),
        }),
      ]);
    });

    /** @scenario "A query automation delivers the message its preview showed" */
    it("posts to an incoming Slack webhook what the preview showed", async () => {
      const delivered = await deliver({ delivery: SLACK, condition: QUERY });
      const preview = await renderTriggerSlack({
        templateType: "string",
        template: null,
        context: previewContext(delivered),
        defaults: defaultsForSourceKind("trace"),
      });

      expect(delivered.sent.legacySlackWebhooks).toEqual([]);
      expect(delivered.sent.slackWebhooks).toEqual([
        expect.objectContaining({ payload: preview.payload }),
      ]);
    });

    /** @scenario "A query automation delivers the message its preview showed" */
    it("posts to a webhook the body the preview showed", async () => {
      const delivered = await deliver({ delivery: WEBHOOK, condition: QUERY });
      const preview = await renderWebhookBody({
        template: null,
        context: previewContext(delivered),
        contentType: "application/json",
      });

      expect(delivered.sent.webhooks).toEqual([expect.objectContaining({ body: preview.body })]);
    });

    it("keeps a configured message", async () => {
      const { sent } = await deliver({ delivery: EMAIL, condition: QUERY, message: "Call Ada" });

      expect(sent.emails[0]?.html).toContain("Call Ada");
    });
  });

  describe("given an automation made from filters", () => {
    /** @scenario "An automation made from filters keeps the message it sends today" */
    it.each([
      { made: "from filters", condition: { query: null, queryMigration: null } },
      { made: "from filters and migrated to a query", condition: MIGRATED },
    ])("sends the layout it had when made $made", async ({ condition }) => {
      const { sent: email } = await deliver({ delivery: EMAIL, condition });
      const { sent: slack } = await deliver({ delivery: SLACK, condition });

      expect(email.legacyEmails).toHaveLength(1);
      expect(email.emails).toEqual([]);
      expect(slack.legacySlackWebhooks).toHaveLength(1);
      expect(slack.slackWebhooks).toEqual([]);
    });
  });
});
