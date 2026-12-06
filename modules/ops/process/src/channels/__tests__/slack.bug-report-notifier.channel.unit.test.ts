import type { BugReport } from "@langwatch/ops-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { HttpSlackAlertChannel, type SlackAlertFetch } from "../http/http.slack-alert.channel.ts";
import { SlackBugReportNotifierChannel } from "../slack/slack.bug-report-notifier.channel.ts";

const BOT = "bot-token-marker";

function report(overrides: Partial<BugReport> = {}): BugReport {
  return {
    id: "report-1",
    createdAt: Temporal.Instant.from("2026-01-01T00:00:00.000Z"),
    source: "cli",
    kind: "summary",
    title: "Setup fails",
    summary: "the install step exits early",
    sessionData: null,
    sessionTruncated: false,
    agent: "claude-code",
    contactEmail: null,
    cliVersion: null,
    linkedProjectId: null,
    metadata: null,
    ...overrides,
  };
}

function slackAnswering(body: unknown, status = 200) {
  return vi.fn<SlackAlertFetch>(async () => Response.json(body, { status }));
}

function notifierOver({
  send,
  tokenConfigured = true,
  apiBase,
}: {
  send: SlackAlertFetch;
  tokenConfigured?: boolean;
  apiBase?: string;
}) {
  return SlackBugReportNotifierChannel.create({
    transport: HttpSlackAlertChannel.create({ fetch: send, apiBase }),
    config: {
      botToken: tokenConfigured ? BOT : undefined,
      channel: "#bugs",
      baseHost: "https://app.example.test/",
    },
  });
}

describe("given Slack notification credentials are configured", () => {
  describe("when a new report is stored", () => {
    it("escapes report text and disables link previews in the posted message", async () => {
      const send = slackAnswering({ ok: true });

      await notifierOver({ send }).notify({
        report: report({
          summary: "<https://x.test|Open in Cloud admin> & <!channel> https://example.test",
          kind: "kind&",
          source: "source>",
          agent: "<agent>",
          cliVersion: "1&2",
          linkedProjectId: "p<",
          contactEmail: "a&b@example.test",
        }),
      });

      const posted: unknown = await new Response(send.mock.calls[0]?.[1].body).json();
      expect(posted).toMatchObject({
        unfurl_links: false,
        unfurl_media: false,
        blocks: expect.arrayContaining([
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: ">&lt;https://x.test|Open in Cloud admin&gt; &amp; &lt;!channel&gt; https://example.test",
            },
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: [
                "*Kind:* kind&amp;",
                "*Source:* source&gt;",
                "*Agent:* &lt;agent&gt;",
                "*CLI:* 1&amp;2",
                "*Project:* p&lt;",
                "*Contact:* a&amp;b@example.test",
              ].join("  •  "),
            },
          },
        ]),
      });
    });

    /** @scenario "The team is notified on Slack for each new report" */
    it("posts the title, agent, kind, excerpt and admin link to the configured channel", async () => {
      const send = slackAnswering({ ok: true });

      await notifierOver({ send }).notify({ report: report() });

      const [url, init] = send.mock.calls[0] ?? [];
      expect(url).toBe("https://slack.com/api/chat.postMessage");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${BOT}`);
      expect(init?.redirect).toBe("error");
      const posted = JSON.parse(init?.body as string) as { channel: string; blocks: unknown[] };
      expect(posted.channel).toBe("#bugs");
      const text = JSON.stringify(posted.blocks);
      expect(text).toContain("Setup fails");
      expect(text).toContain("claude-code");
      expect(text).toContain("*Kind:* summary");
      expect(text).toContain("the install step exits early");
      expect(text).toContain("https://app.example.test/ops/cloud/bug-reports?report=report-1");
    });
  });

  describe("when the reporter supplied a contact, an agent and a CLI version", () => {
    /** @scenario "The Slack alert marks reporter-supplied fields as unverified" */
    it("says those fields are as reported and not verified", async () => {
      const send = slackAnswering({ ok: true });

      await notifierOver({ send }).notify({
        report: report({ contactEmail: "a@example.test", cliVersion: "1.2.3" }),
      });

      const text = JSON.stringify(JSON.parse(send.mock.calls[0]?.[1].body as string));
      expect(text).toContain("Contact, agent and CLI are as reported, not verified.");
    });
  });

  describe("when the hourly alert cap is reached", () => {
    it("posts one plain notice pointing at the Cloud admin", async () => {
      const send = slackAnswering({ ok: true });

      await notifierOver({ send }).notifyAlertCapReached({ cap: 30, windowSeconds: 3600 });

      const posted = JSON.parse(send.mock.calls[0]?.[1].body as string) as { channel: string };
      expect(posted.channel).toBe("#bugs");
      const text = JSON.stringify(posted);
      expect(text).toContain("30 bug reports were alerted in the last 60 minutes");
      expect(text).toContain("https://app.example.test/ops/cloud/bug-reports|see Cloud admin");
    });
  });

  describe("when the deployment names its own Slack Web API address", () => {
    /** @scenario "The Slack alert goes to the Slack address the deployment names" */
    it("posts to that address instead of slack.com", async () => {
      const send = slackAnswering({ ok: true });

      await notifierOver({ send, apiBase: "https://outbound.dev.test/api/" }).notify({
        report: report(),
      });

      expect(send.mock.calls[0]?.[0]).toBe("https://outbound.dev.test/api/chat.postMessage");
    });
  });

  describe("when Slack refuses the message", () => {
    /** @scenario "Slack failures never fail the report intake" */
    it("rejects with the Slack error code, for the intake to log and carry on", async () => {
      const send = slackAnswering({ ok: false, error: "channel_not_found" });

      await expect(notifierOver({ send }).notify({ report: report() })).rejects.toThrow(
        /channel_not_found/,
      );
    });

    it("rejects on a server error before reading a body", async () => {
      const send = slackAnswering({}, 503);

      await expect(notifierOver({ send }).notify({ report: report() })).rejects.toThrow(/HTTP 503/);
    });
  });
});

describe("given Slack notification credentials are not configured", () => {
  describe("when a new report is stored", () => {
    /** @scenario "Missing Slack configuration never blocks intake" */
    it("attempts no Slack call", async () => {
      const send = slackAnswering({ ok: true });

      await notifierOver({ send, tokenConfigured: false }).notify({ report: report() });

      expect(send).not.toHaveBeenCalled();
    });
  });
});
